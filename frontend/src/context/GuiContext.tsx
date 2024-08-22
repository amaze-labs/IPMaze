import { createContext, useContext, useState } from "react";

export interface GuiContextType {
  mode: "edit" | "view";
  setMode: (mode: "edit" | "view") => void;
}

const GuiContext = createContext<GuiContextType>({
  mode: "edit",
  setMode: () => {}, // Default implementation
});

export const useGuiContext = () => useContext(GuiContext);

export const GuiProvider = ({ children }: { children: React.ReactNode }) => {
  const [mode, setMode] = useState<GuiContextType["mode"]>("edit");

  return (
    <GuiContext.Provider value={{ mode, setMode }}>
      {children}
    </GuiContext.Provider>
  );
};
