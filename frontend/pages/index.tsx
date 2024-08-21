import { TextInput } from "@mantine/core";
import { BaseModal } from "../components/Modal/BaseModal";
import { SiteCard } from "../components/SiteCard/siteCard";
import { Site } from "../types/site";
import { AddNewSiteModal } from "../components/Modal/AddNewSiteModal";

export default function SitesxPage() {
  const sites: Site[] = [
    {
      id: 1,
      name: "Azzate",
      description: "Azzate description",
      longitude: 1.0,
      latutude: 1.0,
      address: "Viao Isozaki 10, Azzate VA, Italy",
    },
    {
      id: 2,
      name: "Cerro",
      description: "Cerro description",
      longitude: 1.0,
      latutude: 1.0,
      address: "Cerro address",
    },
  ];

  return (
    <>
      <p>Sites</p>
      <div style={{ marginLeft: "100%", marginRight: "10%" }}>
        <AddNewSiteModal />
      </div>

      <div style={{ marginTop: "100px", display: "flex", flexWrap: "wrap" }}>
        {sites.map((site) => {
          return <SiteCard key={site.id} site={site} />;
        })}
      </div>
    </>
  );
}
