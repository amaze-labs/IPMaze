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
    },
    {
      id: 4,
      name: "Site 4",
      description: "Description for Site 4",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 5,
      name: "Site 5",
      description: "Description for Site 5",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 6,
      name: "Site 6",
      description: "Description for Site 6",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 7,
      name: "Site 7",
      description: "Description for Site 7",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 8,
      name: "Site 8",
      description: "Description for Site 8",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 9,
      name: "Site 9",
      description: "Description for Site 9",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 10,
      name: "Site 10",
      description: "Description for Site 10",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 11,
      name: "Site 11",
      description: "Description for Site 11",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 12,
      name: "Site 12",
      description: "Description for Site 12",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 13,
      name: "Site 13",
      description: "Description for Site 13",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 14,
      name: "Site 14",
      description: "Description for Site 14",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 15,
      name: "Site 15",
      description: "Description for Site 15",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 16,
      name: "Site 16",
      description: "Description for Site 16",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 17,
      name: "Site 17",
      description: "Description for Site 17",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 18,
      name: "Site 18",
      description: "Description for Site 18",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 19,
      name: "Site 19",
      description: "Description for Site 19",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 20,
      name: "Site 20",
      description: "Description for Site 20",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 21,
      name: "Site 21",
      description: "Description for Site 21",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 22,
      name: "Site 22",
      description: "Description for Site 22",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 23,
      name: "Site 23",
      description: "Description for Site 23",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 24,
      name: "Site 24",
      description: "Description for Site 24",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 25,
      name: "Site 25",
      description: "Description for Site 25",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 26,
      name: "Site 26",
      description: "Description for Site 26",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 27,
      name: "Site 27",
      description: "Description for Site 27",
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
