import { Site } from "@/types/site";
import { Card, CardFooter, Image, Tooltip } from "@heroui/react";

export default function SiteCard({ site }: { site: Site }) {
  const openSiteHandler = () => { 
    console.log("Opening site: ", site.name);
    
  }
  
    return (
        <Card isPressable isFooterBlurred className="order-none w-56 h-56" radius="lg" onPress={() => {console.log("Card pressed")}}>
          <Image
            alt="Woman listing to music"
            className="object-cover"
            src={site.image}
          />
          <CardFooter className="justify-center before:bg-white/10 border-white/20 border-1 overflow-hidden py-1 absolute before:rounded-xl rounded-large bottom-1 w-[calc(100%_-_8px)] h-[calc(100%_-_11rem)] shadow-small ml-1 z-10">
            <Tooltip content={site.name} color="default" offset={15}>
              <p className="text-base truncate text-white/80 text-nowrap">
                {site.name}
              </p>
            </Tooltip>
          </CardFooter>
        </Card>
    );
}