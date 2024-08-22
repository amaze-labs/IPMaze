import "@mantine/core/styles.css";
import { createTheme, MantineProvider } from "@mantine/core";
import {
  createBrowserRouter,
  Route,
  RouterProvider,
  Routes,
} from "react-router-dom";

import { Navbar } from "./components/NavBar/Navbar";
import SitesPage from "./pages/sites";
import NetworkPage from "./pages/network";
import HostPage from "./pages/host";
import VlansPage from "./pages/vlan";
import WifiPage from "./pages/wifi";
import LabelPage from "./pages/label";
import { GuiProvider } from "./context/GuiContext";
import { DataProvider } from "./context/DataContext";

const theme = createTheme({
  /** Put your mantine theme override here */
});

function App() {
  return (
    <MantineProvider theme={theme} defaultColorScheme="dark">
      <GuiProvider>
        <DataProvider>
          <div style={{ display: "flex" }}>
            <Navbar />
            <div style={{ padding: 30, width: "calc(100% - 380px)" }}>
              <Routes>
                <Route path="/" element={<SitesPage />} />
                <Route path="/network" element={<NetworkPage />} />
                <Route path="/host" element={<HostPage />} />
                <Route path="/vlan" element={<VlansPage />} />
                <Route path="/wifi" element={<WifiPage />} />
                <Route path="/label" element={<LabelPage />} />
              </Routes>
            </div>
          </div>
        </DataProvider>
      </GuiProvider>
    </MantineProvider>
  );
}

export default App;
