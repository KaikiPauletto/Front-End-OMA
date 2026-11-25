// Liga/desliga o assistente de busca com IA sem mexer no código.
// Opt-in: só aparece com EXPO_PUBLIC_ASSISTANT_ENABLED=true (ou 1/on/yes) no .env.
// Acesso estático: o Expo só embute variáveis EXPO_PUBLIC_ escritas assim, e o
// valor entra no bundle ao iniciar; reinicie com `npx expo start --clear` ao mudar.
export function isAssistantEnabled() {
  const value = process.env.EXPO_PUBLIC_ASSISTANT_ENABLED?.trim().toLowerCase();
  return ['true', '1', 'on', 'yes'].includes(value);
}
