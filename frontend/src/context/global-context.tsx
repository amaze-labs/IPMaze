import React, { createContext, useState, ReactNode } from 'react';
import { Site } from '../types/site';
import Cookies from 'js-cookie';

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
const decodeFromBase64 = (base64String: string): object => {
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
    console.log("Selected Site:", site);
    Cookies.set("selectedSite", encodeToBase64(site));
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
