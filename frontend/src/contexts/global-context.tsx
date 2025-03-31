import { createContext, useState, ReactNode, useEffect } from "react";
import { Site } from "../types/site";
import { Network } from "@/types/network";
import { Interface } from "@/types/interface";

type GlobalContextType = {
  sites: Site[];
  setSites: (sites: Site[]) => void;
  networks: Network[];
  setNetworks: (networks: Network[]) => void;
  interfaces: Interface[];
  selectedNetwork: Network | null;
  selectedSite: Site | null;
  selectedHost: Interface | null;
  handleSelectSite: (site: Site) => void;
  handleSelectedNetwork: (network: Network) => void;
  handleSelectedHost: (host: Interface) => void;
  isDarkMode: boolean;
  handleChangeTheme: () => void;
};

const GlobalContext = createContext<GlobalContextType | undefined>(undefined);

const encodeToBase64 = (obj: object): string => {
  const jsonString = JSON.stringify(obj);
  return btoa(jsonString);
};
const decodeFromBase64 = <T,>(base64String: string): T => {
  const jsonString = atob(base64String);
  return JSON.parse(jsonString);
};

const GlobalProvider = ({ children }: { children: ReactNode }) => {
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
      },
      wifi: {
        id: 1,
        ssid: "Ferrario-Wifi",
        password: "password",
        band: ["2.4Ghz", "5Ghz"],
        security: "WPA2",
        description: "Wifi for clients",
      },
      siteId: 1,
      description: "Clients Network",
      cidr: "10.10.100.0/24",
      gateway: "10.10.100.1",
      dhcp: {
        id: 1,
        range: "10.10.100.100-10.10.100.254",
        dns: ["10.10.143.2", "10.10.143.3"],
        leaseTime: 3600,
      },
    },
    {
      id: 2,
      vlan: {
        id: 2,
        vlanId: 200,
      },
      wifi: {
        id: 2,
        ssid: "Ferrario-Guest",
        password: "password",
        band: ["2.4Ghz"],
        security: "WPA2",
        description: "Wifi for guests",
      },
      siteId: 1,
      description: "Guests Network",
      cidr: "192.168.0.0/24",
      gateway: "192.168.0.1",
      dhcp: {
        id: 2,
        range: "192.168.0.10-192.168.254",
        dns: ["1.1.1.1", "1.0.0.1"],
        leaseTime: 3600,
      },
    },
  ]);
  const [interfaces, setInterfaces] = useState<Interface[]>([
    {
      ip: "10.10.100.2",
      mac: "EE-8F-3C-00-D4-63",
      name: "eth0",
      tagged: false,
      isVirtual: true,
      host: {
        hostname: "azzate-pihole01",
        description: "DNS Server Master",
      },
    },
    {
      ip: "10.10.100.3",
      mac: "12-C7-74-D6-C1-F6",
      name: "eth0",
      tagged: false,
      isVirtual: true,
      host: {
        hostname: "azzate-pihole02",
        description: "DNS Server Replica",
      },
    },
    {
      ip: "10.10.100.11",
      mac: "57-2B-CA-F1-66-CD",
      name: "eth0",
      tagged: false,
      isVirtual: true,
      host: {
        hostname: "azzate-web01",
        description: "Web Server Master",
      },
    },
    {
      ip: "10.10.100.12",
      mac: "79-1A-59-B5-33-3B",
      name: "eth0",
      tagged: false,
      isVirtual: true,
      host: {
        hostname: "azzate-web02",
        description: "Web Server Slave",
      },
    },
    {
      ip: "10.10.100.51",
      mac: "68-A3-66-44-00-4F",
      name: "eth0",
      tagged: false,
      isVirtual: false,
      host: {
        hostname: "azzate-pmox01",
        description: "Web Server Slave",
      },
    },
    {
      ip: "10.10.100.52",
      mac: "CB-1F-9D-55-59-B1",
      name: "eth0",
      tagged: false,
      isVirtual: false,
      host: {
        hostname: "azzate-pmox02",
        description: "Web Server Slave",
      },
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
  const [selectedHost, setSelectedHost] = useState<Interface | null>(
    localStorage.getItem("selectedHost")
      ? decodeFromBase64<Interface>(
          localStorage.getItem("selectedHost") as string
        )
      : null
  );
  const [isDarkMode, setIsDarkMode] = useState<boolean>(
    localStorage.getItem("isDarkMode") === "true" ||
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? true
      : false
  );
  const handleChangeTheme = () => {
    const isCurrentlyDark = localStorage.getItem("isDarkMode") === "true";
    if (isCurrentlyDark) {
      document.body.classList.remove(
        "dark",
        "text-foreground",
        "bg-background"
      );
      localStorage.setItem("isDarkMode", "false");
      setIsDarkMode(false);
    } else {
      document.body.classList.add("dark", "text-foreground", "bg-background");
      localStorage.setItem("isDarkMode", "true");
      setIsDarkMode(true);
    }
  };

  const handleSelectSite = (site: Site) => {
    localStorage.setItem("selectedSite", encodeToBase64(site));
    setSelectedSite(site);
    console.log("Selected Site:", site);
  };

  const handleSelectedNetwork = (network: Network) => {
    localStorage.setItem("selectedNetwork", encodeToBase64(network));
    setSelectedNetwork(network);
    console.log("Selected Network:", network);
  };

  const handleSelectedHost = (host: Interface) => {
    localStorage.setItem("selectedHost", encodeToBase64(host));
    setSelectedHost(host);
    console.log("Selected Host:", host);
  };
  useEffect(() => {
    if (isDarkMode) {
      document.body.classList.add("dark", "text-foreground", "bg-background");
    } else {
      document.body.classList.remove(
        "dark",
        "text-foreground",
        "bg-background"
      );
    }
  }, [isDarkMode]);

  return (
    <GlobalContext.Provider
      value={{
        sites,
        setSites,
        selectedSite,
        handleSelectSite,
        networks,
        setNetworks,
        selectedNetwork,
        handleSelectedNetwork,
        interfaces,
        selectedHost,
        handleSelectedHost,
        handleChangeTheme,
        isDarkMode,
      }}>
      {children}
    </GlobalContext.Provider>
  );
};

export { GlobalContext, GlobalProvider };
