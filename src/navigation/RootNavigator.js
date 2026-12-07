import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../contexts/AuthContext';
import { useCart } from '../contexts/CartContext';
import { AssistantLayout } from '../features/assistant';
import { CartScreen } from '../screens/CartScreen';
import { CategoriesScreen } from '../screens/CategoriesScreen';
import { CheckoutScreen } from '../screens/CheckoutScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { OrdersScreen } from '../screens/OrdersScreen';
import { PaymentResultScreen } from '../screens/PaymentResultScreen';
import { PaymentReturnGateScreen } from '../screens/PaymentReturnGateScreen';
import { clearPendingPaymentReturn, loadPendingPaymentReturn } from '../services/browserSession';
import { ProductDetailsScreen } from '../screens/ProductDetailsScreen';
import { ProductsScreen } from '../screens/ProductsScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { RegisterScreen } from '../screens/RegisterScreen';
import { SellerProductsScreen } from '../screens/SellerProductsScreen';
import { AddSellerProductScreen } from '../screens/AddSellerProductScreen';
import { AnalyticsScreen } from '../screens/AnalyticsScreen';
import { InventoryScreen } from '../screens/InventoryScreen';
import { AboutOMAScreen } from '../screens/AboutOMAScreen';
import { SubcategoriesScreen } from '../screens/SubcategoriesScreen';
import { WelcomeScreen } from '../screens/WelcomeScreen';
import { colors } from '../theme/colors';
import { typography } from '../theme/typography';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function AccountStack() {
  const { user } = useAuth();
  const isCustomer = user?.role === 'CLIENTE';
  const isAdministrator = user?.role === 'ADMINISTRADOR';

  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.canvas },
        animation: 'slide_from_right',
      }}
    >
      <Stack.Screen name="ContaHome" component={ProfileScreen} />
      {isCustomer ? <Stack.Screen name="Pedidos" component={OrdersScreen} /> : null}
      {isAdministrator ? <Stack.Screen name="Inventory" component={InventoryScreen} /> : null}
    </Stack.Navigator>
  );
}

function MainTabs() {
  const { itemCount } = useCart();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const isCustomer = user?.role === 'CLIENTE';
  const isAdministrator = user?.role === 'ADMINISTRADOR';

  return (
    <Tab.Navigator
      // Assistente de busca com IA (opcional): só clientes; veja docs/REMOVER-ASSISTENTE.md.
      layout={({ children }) => (
        <AssistantLayout visible={isCustomer} bottomOffset={64 + insets.bottom}>
          {children}
        </AssistantLayout>
      )}
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.forest,
        tabBarInactiveTintColor: colors.mutedStrong,
        tabBarLabelStyle: {
          fontFamily: typography.family.bodyMedium,
          fontSize: 10,
          fontWeight: '500',
          letterSpacing: 0.36,
          marginTop: 3,
          marginBottom: 2,
        },
        tabBarStyle: {
          height: 64 + insets.bottom,
          width: '100%',
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, 4),
          backgroundColor: 'rgba(253, 249, 244, 0.97)',
          borderTopColor: colors.border,
          borderTopWidth: 1,
          elevation: 0,
        },
        tabBarItemStyle: { flex: 1 },
        tabBarIcon: ({ color, focused }) => {
          const icons = {
            Home: focused ? 'home' : 'home-outline',
            Categorias: focused ? 'grid' : 'grid-outline',
            Carrinho: focused ? 'bag-handle' : 'bag-handle-outline',
            Vendas: focused ? 'pricetags' : 'pricetags-outline',
            Analytics: focused ? 'bar-chart' : 'bar-chart-outline',
            Conta: focused ? 'person' : 'person-outline',
          };
          return <Ionicons name={icons[route.name] || 'grid-outline'} size={18} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ tabBarLabel: 'HOME' }} />
      {isAdministrator ? (
        <Tab.Screen name="Vendas" component={SellerProductsScreen} options={{ tabBarLabel: 'PRODUTOS' }} />
      ) : (
        <Tab.Screen
          name="Categorias"
          component={CategoriesScreen}
          options={isCustomer
            ? { tabBarLabel: 'CATEGORIAS' }
            : { tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }}
        />
      )}
      {isAdministrator ? (
        <Tab.Screen
          name="AdicionarProduto"
          component={AddSellerProductScreen}
          options={{
            tabBarLabel: '',
            tabBarButton: ({ onPress, accessibilityState, style }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Adicionar produto"
                accessibilityState={accessibilityState}
                onPress={onPress}
                style={[style, styles.addTabButton]}
              >
                <View style={styles.addTabCircle}>
                  <Ionicons name="add" size={27} color={colors.white} />
                </View>
              </Pressable>
            ),
          }}
        />
      ) : null}
      {isAdministrator ? (
        <Tab.Screen name="Analytics" component={AnalyticsScreen} options={{ tabBarLabel: 'ANALYTICS' }} />
      ) : null}
      {isCustomer ? (
        <Tab.Screen
          name="Carrinho"
          component={CartScreen}
          options={{
            tabBarLabel: 'CARRINHO',
            tabBarBadge: itemCount > 0 ? itemCount : undefined,
            tabBarBadgeStyle: { backgroundColor: colors.clay, color: colors.white, fontSize: 9 },
          }}
        />
      ) : null}
      <Tab.Screen
        name="Conta"
        component={AccountStack}
        options={{ tabBarLabel: 'CONTA', popToTopOnBlur: true }}
      />
    </Tab.Navigator>
  );
}

const styles = StyleSheet.create({
  addTabButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addTabCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.forest,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.canvas,
  },
});

export function RootNavigator() {
  const { user } = useAuth();
  const isCustomer = user?.role === 'CLIENTE';
  const isAdministrator = user?.role === 'ADMINISTRADOR';
  // Retorno do Stripe guardado antes do login: após entrar como cliente,
  // abre direto a tela de resultado com o mesmo order_id.
  const pendingPaymentReturn = isCustomer ? loadPendingPaymentReturn() : null;
  if (user && !isCustomer) {
    clearPendingPaymentReturn();
  }
  const initialRouteName = !user
    ? 'Welcome'
    : pendingPaymentReturn
      ? 'PaymentResult'
      : 'MainTabs';

  return (
    <Stack.Navigator
      key={user?.id ?? 'guest'}
      initialRouteName={initialRouteName}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.canvas },
        animation: 'slide_from_right',
      }}
    >
      {user ? (
        <>
          <Stack.Screen name="MainTabs" component={MainTabs} />
          <Stack.Screen name="AboutOMA" component={AboutOMAScreen} />
          {isAdministrator ? <Stack.Screen name="Categorias" component={CategoriesScreen} /> : null}
          <Stack.Screen name="Subcategorias" component={SubcategoriesScreen} />
          <Stack.Screen name="Produtos" component={ProductsScreen} />
          <Stack.Screen name="ProductDetails" component={ProductDetailsScreen} />
          {isCustomer ? <Stack.Screen name="Checkout" component={CheckoutScreen} /> : null}
          {isCustomer ? (
            <Stack.Screen
              name="PaymentResult"
              component={PaymentResultScreen}
              initialParams={pendingPaymentReturn
                ? {
                  result: pendingPaymentReturn.result,
                  order_id: pendingPaymentReturn.orderId,
                  ...(pendingPaymentReturn.sessionId
                    ? { session_id: pendingPaymentReturn.sessionId }
                    : {}),
                }
                : undefined}
            />
          ) : null}
        </>
      ) : (
        <>
          <Stack.Screen name="Welcome" component={WelcomeScreen} />
          <Stack.Screen name="Login" component={LoginScreen} />
          <Stack.Screen name="Register" component={RegisterScreen} />
          <Stack.Screen name="PaymentResult" component={PaymentReturnGateScreen} />
        </>
      )}
    </Stack.Navigator>
  );
}
