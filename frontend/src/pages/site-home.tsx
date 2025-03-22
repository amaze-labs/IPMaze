import { GlobalContext } from "@/context/global-context";
import DefaultLayout from "@/layouts/default";
import { useContext } from "react";

export default function SiteHomePage() {
  const site = useContext(GlobalContext)?.selectedSite ?? { name: "Unknown" };

  return (
    <DefaultLayout>
      <div>
        <h1>Site: {site.name} Page</h1>
      </div>
    </DefaultLayout>
  );
}
