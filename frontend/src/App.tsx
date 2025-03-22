import { Route, Routes } from "react-router-dom";

import IndexPage from "@/pages/index";

function App() {
  return (
    <Routes>
      <Route element={<IndexPage />} path="/" />
      <Route element={<>Site</>} path="/site" />
      <Route element={<>Network</>} path="/network" />
      <Route element={<>Settings</>} path="/settings" />
    </Routes>
  );
}

export default App;
