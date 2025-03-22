import { useState, useEffect } from "react";
import { Route, Routes, Link } from "react-router-dom";
import { Button } from "antd";
import Sites from "./pages/Sites";

function App() {
  return (
    <div className="App">
      <Routes>
        <Route path="/" element={<Sites />} å />
      </Routes>
    </div>
  );
}

export default App;
