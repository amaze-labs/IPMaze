import { Site } from "@/types/site";

export default function SiteHomePage({ site }: {site:Site}) { 

    return (
        <div>
            <h1>Site: {site.name} Page</h1>
        </div>
    );
}