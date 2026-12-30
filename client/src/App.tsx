
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { MarketplaceCartProvider } from "./contexts/MarketplaceCartContext";

import Admin from "./pages/Admin";
import AdminLogin from "./pages/AdminLogin";
import AdminPasswordChange from "./pages/AdminPasswordChange";
import Cart from "./pages/Cart";
import Checkout from "./pages/Checkout";
import Dashboard from "./pages/Dashboard";
import ForgotPassword from "./pages/ForgotPassword";
import Home from "./pages/Home";
import Landing from "./pages/Landing";
import Login from "./pages/Login";
import PartnerWithRetailer from "./pages/PartnerWithRetailer";
import Partners from "./pages/Partners";
import Register from "./pages/Register";
import ResetPassword from "./pages/ResetPassword";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Landing} />
      <Route path="/marketplace" component={Home} />
      <Route path="/register" component={Register} />
      <Route path="/login" component={Login} />
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/partners" component={Partners} />
      <Route path="/cart" component={Cart} />
      <Route path="/partner-with-retailer" component={PartnerWithRetailer} />
      <Route path="/checkout" component={Checkout} />
      <Route path="/checkout/result" component={Checkout} />
      <Route path="/dashboard" component={Dashboard} />

      <Route path="/admin/login" component={AdminLogin} />
      <Route path="/admin/change-password" component={AdminPasswordChange} />
      <Route path="/admin" component={Admin} />

      <Route component={NotFound} />
    </Switch>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <TooltipProvider>
          <MarketplaceCartProvider>
            <Toaster />
            <Router />
          </MarketplaceCartProvider>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

