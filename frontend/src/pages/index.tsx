import SiteCard from "@/components/site-card";
import DefaultLayout from "@/layouts/default";
import { Site } from "@/types/site";

export default function IndexPage() {
  const sites: Site[] = [
    {
      id: 1,
      name: "Cassano magnago",
      description: "Description",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 2,
      name: "Azzate",
      description: "Description",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 3,
      name: "Gallarate",
      description: "Description",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    }
  ]; // Example sites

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
