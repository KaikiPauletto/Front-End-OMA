import { useEffect, useReducer, useRef, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../contexts/AuthContext';
import {
  ASSISTANT_MAX_MESSAGE_LENGTH,
  countAssistantChars,
  getAssistantErrorMessage,
  getAssistantRetryAfterMs,
  isAssistantAbort,
  searchAssistant,
} from './assistantService';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import {
  ASSISTANT_SUGGESTIONS,
  assistantChatReducer,
  canSendAssistantMessage,
  createInitialChatState,
  getAssistantCooldownSeconds,
  isAssistantBusy,
} from './assistantChat';
import { ProductCard } from '../../components/ProductCard';

const useNativeDriver = Platform.OS !== 'web';

function TypingIndicator() {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.stagger(
        160,
        dots.map((dot) => Animated.sequence([
          Animated.timing(dot, { toValue: 1, duration: 280, useNativeDriver }),
          Animated.timing(dot, { toValue: 0.3, duration: 280, useNativeDriver }),
        ])),
      ),
    );
    animation.start();
    return () => animation.stop();
  }, [dots]);

  return (
    <View
      accessibilityLabel="O assistente está digitando"
      accessibilityLiveRegion="polite"
      style={[styles.bubble, styles.assistantBubble, styles.typingBubble]}
    >
      {dots.map((dot, index) => (
        <Animated.View key={index} style={[styles.typingDot, { opacity: dot }]} />
      ))}
    </View>
  );
}

function ChatMessage({ message, busy, cooldownSeconds, onRetry, onOpenProduct }) {
  if (message.role === 'user') {
    return (
      <View style={[styles.bubble, styles.userBubble]}>
        <Text style={[styles.bubbleText, styles.userText]}>{message.text}</Text>
      </View>
    );
  }

  const isError = message.kind === 'error';
  const retryBlocked = busy || cooldownSeconds > 0;
  return (
    <View style={styles.assistantBlock}>
      <View style={[styles.bubble, styles.assistantBubble, isError && styles.errorBubble]}>
        <Text style={[styles.bubbleText, isError && styles.errorText]}>{message.text}</Text>
        {isError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: retryBlocked }}
            disabled={retryBlocked}
            onPress={() => onRetry(message.id)}
            style={({ pressed }) => [
              styles.retryButton,
              retryBlocked && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name="refresh" size={14} color={colors.forest} />
            <Text style={styles.retryText}>
              {cooldownSeconds > 0 ? `Tentar de novo em ${cooldownSeconds}s` : 'Tentar de novo'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {message.products?.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.productsRow}
        >
          {message.products.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              layout="compact"
              showAction={false}
              onPress={() => onOpenProduct(product)}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

export function AssistantLauncher({ bottomOffset = 0 }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { token } = useAuth();
  const [visible, setVisible] = useState(false);
  const [state, dispatch] = useReducer(assistantChatReducer, undefined, createInitialChatState);
  const scrollRef = useRef(null);
  const [now, setNow] = useState(() => Date.now());
  const busy = isAssistantBusy(state);
  const cooldownSeconds = getAssistantCooldownSeconds(state, now);
  const canSend = canSendAssistantMessage(state, state.draft, now);
  const hasConversation = state.messages.some((message) => message.role === 'user');
  const pendingRequestId = state.pending?.requestId;

  // Cada requisição pendente dispara uma chamada; fechar o modal (cancelled)
  // limpa o pending e o cleanup aborta a chamada em andamento.
  useEffect(() => {
    if (!state.pending) {
      return undefined;
    }
    const { requestId, text } = state.pending;
    const controller = new AbortController();
    searchAssistant(text, token, { signal: controller.signal }).then(
      (result) => dispatch({ type: 'received', requestId, result }),
      (error) => {
        if (isAssistantAbort(error, controller.signal)) {
          return;
        }
        const failedAt = Date.now();
        setNow(failedAt);
        dispatch({
          type: 'failed',
          requestId,
          message: getAssistantErrorMessage(error),
          retryAfterMs: getAssistantRetryAfterMs(error, failedAt),
          now: failedAt,
        });
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRequestId]);

  // Relógio da contagem regressiva do 429; só roda enquanto há espera.
  useEffect(() => {
    if (state.cooldownUntil === null) {
      return undefined;
    }
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= state.cooldownUntil) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [state.cooldownUntil]);

  function close() {
    dispatch({ type: 'cancelled' });
    setVisible(false);
  }

  function openProduct(product) {
    close();
    navigation.navigate('ProductDetails', { productId: product.id });
  }

  function send(text) {
    const sentAt = Date.now();
    dispatch(text === undefined ? { type: 'send', now: sentAt } : { type: 'send', text, now: sentAt });
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Abrir assistente de busca"
        onPress={() => setVisible(true)}
        style={({ pressed }) => [
          styles.fab,
          { bottom: bottomOffset + 16 },
          pressed && styles.pressed,
        ]}
      >
        <Ionicons name="sparkles" size={24} color={colors.white} />
      </Pressable>

      <Modal animationType="slide" transparent visible={visible} onRequestClose={close}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.backdrop}
        >
          <Pressable accessibilityLabel="Fechar assistente" style={styles.backdropTouch} onPress={close} />
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <View style={styles.header}>
              <View style={styles.headerTitle}>
                <View style={styles.headerIcon}>
                  <Ionicons name="sparkles" size={16} color={colors.white} />
                </View>
                <Text style={styles.title}>Assistente OMA</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Fechar assistente"
                hitSlop={10}
                onPress={close}
              >
                <Ionicons name="close" size={24} color={colors.mutedStrong} />
              </Pressable>
            </View>

            <ScrollView
              ref={scrollRef}
              style={styles.messages}
              contentContainerStyle={styles.messagesContent}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
            >
              {state.messages.map((message) => (
                <ChatMessage
                  key={message.id}
                  message={message}
                  busy={busy}
                  cooldownSeconds={cooldownSeconds}
                  onRetry={(messageId) => dispatch({ type: 'retry', messageId, now: Date.now() })}
                  onOpenProduct={openProduct}
                />
              ))}
              {!hasConversation ? (
                <View style={styles.chips}>
                  {ASSISTANT_SUGGESTIONS.map((suggestion) => (
                    <Pressable
                      key={suggestion}
                      accessibilityRole="button"
                      disabled={busy || cooldownSeconds > 0}
                      onPress={() => send(suggestion)}
                      style={({ pressed }) => [
                        styles.chip,
                        (busy || cooldownSeconds > 0) && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.chipText}>{suggestion}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              {busy ? <TypingIndicator /> : null}
            </ScrollView>

            <View style={styles.composer}>
              <View style={styles.inputWrapper}>
                <TextInput
                  accessibilityLabel="Mensagem para o assistente"
                  value={state.draft}
                  onChangeText={(text) => dispatch({ type: 'draftChanged', text })}
                  onSubmitEditing={() => send()}
                  submitBehavior="submit"
                  returnKeyType="send"
                  placeholder="O que tu procuras, tchê?"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                />
                <Text style={styles.counter}>
                  {countAssistantChars(state.draft)}/{ASSISTANT_MAX_MESSAGE_LENGTH}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Enviar mensagem"
                accessibilityState={{ disabled: !canSend }}
                disabled={!canSend}
                onPress={() => send()}
                style={({ pressed }) => [
                  styles.sendButton,
                  !canSend && styles.sendDisabled,
                  pressed && canSend && styles.pressed,
                ]}
              >
                <Ionicons name="send" size={18} color={colors.white} />
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    right: 18,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.forest,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
    zIndex: 10,
  },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.5 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(28, 28, 25, 0.45)',
    justifyContent: 'flex-end',
  },
  backdropTouch: { flex: 1 },
  sheet: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    height: '82%',
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.forest,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: colors.ink,
    fontFamily: typography.family.display,
    fontSize: typography.size.heading,
  },
  messages: { flex: 1 },
  messagesContent: { padding: 16, gap: 12 },
  assistantBlock: { gap: 10 },
  bubble: {
    maxWidth: '85%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
  },
  assistantBubble: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderTopLeftRadius: 4,
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: colors.forest,
    borderTopRightRadius: 4,
  },
  errorBubble: { backgroundColor: colors.clayLight },
  bubbleText: {
    color: colors.ink,
    fontFamily: typography.family.body,
    fontSize: typography.size.body,
    lineHeight: 20,
  },
  userText: { color: colors.white },
  errorText: { color: colors.editorial },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.forest,
    backgroundColor: colors.canvas,
  },
  retryText: {
    color: colors.forest,
    fontFamily: typography.family.bodyMedium,
    fontSize: typography.size.small,
    fontWeight: '600',
  },
  productsRow: { gap: 10, paddingRight: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.forest,
    backgroundColor: colors.sage,
  },
  chipText: {
    color: colors.forest,
    fontFamily: typography.family.bodyMedium,
    fontSize: typography.size.small,
    fontWeight: '600',
  },
  typingBubble: { flexDirection: 'row', gap: 5, paddingVertical: 14 },
  typingDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.mutedStrong,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  inputWrapper: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    backgroundColor: colors.white,
    paddingLeft: 16,
    paddingRight: 12,
  },
  input: {
    flex: 1,
    minHeight: 44,
    color: colors.ink,
    fontFamily: typography.family.body,
    fontSize: typography.size.body,
  },
  counter: {
    color: colors.muted,
    fontFamily: typography.family.body,
    fontSize: typography.size.caption,
    marginLeft: 6,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.forest,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { backgroundColor: colors.mutedStrong, opacity: 0.4 },
});
