import { StyleSheet, View } from 'react-native';
import { AssistantLauncher } from './AssistantLauncher';
import { isAssistantEnabled } from './config';

// Envolve o conteúdo de um navigator (prop `layout` do React Navigation) e
// sobrepõe o botão flutuante do assistente. Desligado, devolve o conteúdo
// sem nenhum elemento extra.
export function AssistantLayout({ children, visible = true, bottomOffset = 0 }) {
  if (!visible || !isAssistantEnabled()) {
    return children;
  }
  return (
    <View style={styles.container}>
      {children}
      <AssistantLauncher bottomOffset={bottomOffset} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
