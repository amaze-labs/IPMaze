import React, { createContext, useState, ReactNode } from 'react';
import { Site } from '../types/site';

type GlobalContextType = {
    sites: Site[];
    setSites: React.Dispatch<React.SetStateAction<Site[]>>;
    selectedSite: Site | null;
    setSelectedSite: React.Dispatch<React.SetStateAction<Site | null>>;
    handleSelectSite: (site: Site) => void;
};

const GlobalContext = createContext<GlobalContextType | undefined>(undefined);

const GlobalProvider = ({ children }: { children: ReactNode }) => {
    const [sites, setSites] = useState<Site[]>([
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
    ]);
    const [selectedSite, setSelectedSite] = useState<Site | null>(null);

    const handleSelectSite = (site: Site) => {
        setSelectedSite(site);
        console.log("Selected Site:",site);
    };

    return (
        <GlobalContext.Provider value={{ sites, setSites, selectedSite, setSelectedSite, handleSelectSite }}>
            {children}
        </GlobalContext.Provider>
    );
};

export { GlobalContext, GlobalProvider };
