import SiteCard from "@/components/site-card";
import DefaultLayout from "@/layouts/default";
import { useContext } from "react";
import { GlobalContext } from "@/contexts/global-context";

export default function IndexPage() {
  const context = useContext(GlobalContext);

  if (!context) {
    return <div>Error: GlobalContext is undefined</div>;
  }

  const { sites } = context;

  return (
    <DefaultLayout>
      <div className="flex flex-wrap gap-4 place-content-center">
        {sites.map((site) => (
          <SiteCard key={site.id} site={site} />
        ))}
      </div>
    </DefaultLayout>
  );
}
