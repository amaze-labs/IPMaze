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
const decodeFromBase64 = <T,>(base64String: string): T => {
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

  const [networks, setNetworks] = useState<Network[]>([
    {
      id: 1,
      vlan: {
        id: 1,
        vlanId: 100,
        name: "Client VLAN",
        description: "Vlan for clients",
      },
      wifi: {
        id: 1,
        ssid: "Ferrario-Wifi",
        password: "password",
        band: "2.4Ghz",
        security: "WPA2",
        description: "Wifi for clients",
      },
      siteId: 1,
      description:
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer vel nisl vel libero vulputate scelerisque. ",
      cidr: "10.10.100.0/24",
      gateway: "10.10.100.1",
      dns: ["10.10.143.2", "10.10.143.3"],
      dhcp: false,
      dhcpRange: "10.10.100.100-10.10.100.254",
    },
    {
      id: 2,
      vlan: {
        id: 2,
        vlanId: 200,
        name: "Guest VLAN",
        description: "Vlan for guests",
      },
      wifi: {
        id: 2,
        ssid: "Ferrario-Guest",
        password: "password",
        band: "2.4Ghz",
        security: "WPA2",
        description: "Wifi for guests",
      },
      siteId: 1,
      description:
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer vel nisl vel libero vulputate scelerisque. ",
      cidr: "192.168.0.0/24",
      gateway: "192.168.0.1",
      dns: ["1.1.1.1", "1.0.0.1"],
      dhcp: true,
      dhcpRange: "192.168.0.10-192.168.254",
    },
  ]);
  const [selectedNetwork, setSelectedNetwork] = useState<Network | null>(
    localStorage.getItem("selectedNetwork")
      ? decodeFromBase64<Network>(
          localStorage.getItem("selectedNetwork") as string
        )
      : null
  );

  const [selectedSite, setSelectedSite] = useState<Site | null>(
    localStorage.getItem("selectedSite")
      ? decodeFromBase64<Site>(localStorage.getItem("selectedSite") as string)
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
