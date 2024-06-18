import { SiteCard } from "../components/SiteCard/siteCard";
import { Site } from "../types/site";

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
      <div style={{ marginTop: "100px" }}>
        <SiteCard site={sites[0]} />
      </div>
    </>
  );
}
