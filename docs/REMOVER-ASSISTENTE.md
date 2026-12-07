# Como desligar ou remover o assistente de busca com IA

O assistente de busca (`POST /ws/assistant/search`) é opcional e fica isolado em `src/features/assistant/`. Há dois caminhos.

## 1. Só desligar (sem mexer no código)

No `.env`:

```env
EXPO_PUBLIC_ASSISTANT_ENABLED=false
```

Depois reinicie o Expo limpando o cache, porque o valor entra no bundle ao iniciar:

```bash
npx expo start --clear
```

Desligado, o botão flutuante não aparece e nenhuma chamada ao assistente é feita. `AssistantLayout` devolve as abas sem nenhum elemento extra. O padrão já é desligado: sem a variável, o assistente não aparece.

## 2. Remover de vez

### Arquivos para apagar

| Caminho | Conteúdo |
|---|---|
| `src/features/assistant/` | Serviço, simulação, lógica do chat, interface, flag e `index.js` |
| `tests/assistant/` | Testes do serviço, do chat e da flag |
| `docs/REMOVER-ASSISTENTE.md` | Este guia |

```bash
git rm -r src/features/assistant tests/assistant docs/REMOVER-ASSISTENTE.md
```

### Ponto de encaixe: `src/navigation/RootNavigator.js`

É o único arquivo do app que importa o assistente. Remova o import:

```js
import { AssistantLayout } from '../features/assistant';
```

Depois remova a prop `layout` (e o comentário acima dela) do `<Tab.Navigator>` em `MainTabs`:

```jsx
      // Assistente de busca com IA (opcional): só clientes; veja docs/REMOVER-ASSISTENTE.md.
      layout={({ children }) => (
        <AssistantLayout visible={isCustomer} bottomOffset={64 + insets.bottom}>
          {children}
        </AssistantLayout>
      )}
```

Nada mais no navegador depende do assistente.

### Documentação e configuração

- `README.md`: apague a seção **Assistente de busca com IA (opcional)**.
- `.env.example` e o seu `.env`: apague o bloco com `EXPO_PUBLIC_ASSISTANT_ENABLED` e `EXPO_PUBLIC_ASSISTANT_MOCK`.

### Mudanças compartilhadas que podem ficar

O assistente reaproveita dois pontos de `src/services/`. Eles não fazem nada sozinhos e podem continuar no código:

- `productService.js`: `mapProduct` passou a ser exportado. Se quiser reverter, troque `export function mapProduct` por `function mapProduct` (nada mais o importa).
- `apiClient.js`: `ApiError` guarda os headers da resposta em `error.headers`, usado para ler o `Retry-After`. Isso é inofensivo para os outros serviços; para reverter, apague a linha `this.headers = response.headers ?? null;`.

### Conferir

```bash
# Não deve sobrar nenhuma referência (fora deste guia, se ainda existir)
git grep -n -i -E "assistant|assistente" -- src tests README.md .env.example

# Testes do resto do app
node --test tests/

# Bundle web compila sem o assistente
npx expo export --platform web
```

O back (`assistant-api`) é independente: remover o recurso do app não exige mudança nele.
