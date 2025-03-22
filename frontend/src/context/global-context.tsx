import React, { createContext, useState, ReactNode } from 'react';
import { Site } from '../types/site';
import Cookies from 'js-cookie';
import { Network } from '@/types/network';

type GlobalContextType = {
  sites: Site[];
  setSites: React.Dispatch<React.SetStateAction<Site[]>>;
  selectedSite: Site | null;
  setSelectedSite: React.Dispatch<React.SetStateAction<Site | null>>;
  handleSelectSite: (site: Site) => void;
};

const GlobalContext = createContext<GlobalContextType | undefined>(undefined);

const encodeToBase64 = (obj: object): string => {
  const jsonString = JSON.stringify(obj);
  return btoa(jsonString);
};
// TODO: Implement decodeFromBase64
const decodeFromBase64 = (base64String: string): Site => {
  const jsonString = atob(base64String);
  return JSON.parse(jsonString);
};

const GlobalProvider = ({ children }: { children: ReactNode }) => {
  const allCookies = Cookies.get();
  const cookiesArray = Object.entries(allCookies);
  console.log("All Cookies:", cookiesArray);
  const [sites, setSites] = useState<Site[]>([
    {
      id: 1,
      name: "Cassano magnago",
      description:
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer vel nisl vel libero vulputate scelerisque. ",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 2,
      name: "Azzate",
      description:
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer vel nisl vel libero vulputate scelerisque. ",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
    {
      id: 3,
      name: "Gallarate",
      description:
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer vel nisl vel libero vulputate scelerisque. ",
      latitude: 45.6588,
      longitude: 8.8613,
      image: "https://heroui.com/images/hero-card.jpeg",
    },
  ]);
    
    const [networks, setNetworks] = useState<Network[]>([]);
    const [selectedNetwork, setSelectedNetwork] = useState<Network | null>(
        
    );
    
  const [selectedSite, setSelectedSite] = useState<Site | null>(
    localStorage.getItem("selectedSite")
      ? decodeFromBase64(localStorage.getItem("selectedSite") as string)
      : null
  );

  const handleSelectSite = (site: Site) => {
    localStorage.setItem("selectedSite", encodeToBase64(site));
    setSelectedSite(site);
    console.log("Selected Site:", site);
  };

  return (
    <GlobalContext.Provider
      value={{
        sites,
        setSites,
        selectedSite,
        setSelectedSite,
        handleSelectSite,
      }}>
      {children}
    </GlobalContext.Provider>
  );
};

export { GlobalContext, GlobalProvider };
