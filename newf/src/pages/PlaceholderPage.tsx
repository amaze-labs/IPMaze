import { Construction } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";

export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className="animate-fade-in">
      <header className="pb-6">
        <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5">
          Module
        </p>
        <h1 className="text-3xl md:text-4xl font-semibold tracking-tight">
          <span className="bg-gradient-text bg-clip-text text-transparent">{title}</span>
        </h1>
      </header>
      <EmptyState
        icon={<Construction size={24} />}
        title="Coming soon"
        description={`${title} management is on its way. Sites first — the rest will roll out shortly.`}
      />
    </div>
  );
}
