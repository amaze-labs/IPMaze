import { Route, Routes } from "react-router-dom";
import { GlobalProvider } from "./contexts/global-context";
import IndexPage from "@/pages/index";
import SiteHomePage from "./pages/site-home";
import Network from "./pages/network";

function App() {
  return (
    <GlobalProvider>
      <Routes>
        <Route element={<IndexPage />} path="/" />
        <Route element={<SiteHomePage />} path="/site" />
        <Route element={<Network />} path="/network" />
        <Route element={<>Settings</>} path="/settings" />
      </Routes>
    </GlobalProvider>
  );
}

export default App;
