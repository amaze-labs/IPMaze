import { Route, Routes } from "react-router-dom";
import { GlobalProvider } from "./contexts/global-context";
import IndexPage from "@/pages/index";
import SiteHomePage from "./pages/site-home";
import Network from "./pages/network";
import Login from "./pages/Login";
import Register from "./pages/register";
import { AuthContext } from "./contexts/auth-context";
import { useContext } from "react";
import NotFoundPage from "./pages/not-found";

function App() {
  const { user } = useContext(AuthContext)!;
  return (
    <GlobalProvider>
      <Routes>
        {user ? (
          <>
            <Route element={<IndexPage />} path="/" />
            <Route element={<SiteHomePage />} path="/site" />
            <Route element={<Network />} path="/network" />
            <Route element={<>Settings</>} path="/settings" />
          </>
        ) : (
          <>
            <Route element={<Login />} path="/login" />
            <Route element={<Register />} path="/register" />
          </>
        )}
        <Route element={<NotFoundPage />} path="*" />
      </Routes>
    </GlobalProvider>
  );
}

export default App;
