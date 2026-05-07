import { Outlet } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { AuroraBackground } from "@/components/common/AuroraBackground";

export function AppShell() {
  return (
    <div className="relative min-h-dvh flex">
      <AuroraBackground />
      <Sidebar />
      <main className="flex-1 min-w-0 overflow-x-hidden">
        <div className="max-w-[1400px] mx-auto px-6 md:px-10 py-8 md:py-10">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
