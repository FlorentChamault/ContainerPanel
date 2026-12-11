import { Outlet } from "react-router-dom";

// La navigation entre sections Admin est dans la sidebar (DashboardLayout) ;
// chaque section affiche son propre titre.
export default function AdminArea() {
  return <Outlet />;
}
