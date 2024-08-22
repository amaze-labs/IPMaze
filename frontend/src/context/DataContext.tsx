import { createContext, useContext, useEffect, useState } from "react";
import { Site } from "../types/site";
import { vlan } from "../types/vlan";

const endponit = "http://localhost:8080";
const user = "root";
const password = "root";

export interface DataContextType {
  loading: boolean;
  setLoading: (loading: boolean) => void;
  sites: Site[] | undefined;
  setSites: (sites: Site[] | undefined) => void;
  vlans: vlan[] | undefined;
  setVlans: (vlans: vlan[] | undefined) => void;
}

const DataContext = createContext<DataContextType>({
  sites: [],
  setSites: () => {}, // Default implementation
  loading: true,
  setLoading: () => {},
  vlans: [],
  setVlans: () => {},
});

export const useGuiContext = () => useContext(DataContext);

export const DataProvider = ({ children }: { children: React.ReactNode }) => {
  const [sites, setSites] = useState<DataContextType["sites"]>([]);
  const [loading, setLoading] = useState<DataContextType["loading"]>(true);
  const [vlans, setVlans] = useState<DataContextType["vlans"]>([]);

  const fetchSites = async () => {
    try {
      const response = await fetch(endponit + "/api/site/");
      const data = await response.json();
      console.log(data);
      setSites(data);
    } catch (error) {
      console.error("Error fetching data", error);
    }
  };

  const fetchVlans = async () => {
    try {
      const response = await fetch(endponit + "/api/vlan/");
      const data = await response.json();
      console.log(data);
      setVlans(data);
    } catch (error) {
      console.error("Error fetching data", error);
    }
  };

  useEffect(() => {
    const fetchData = async () => {
      console.log("fetching data");
      setLoading(true);
      fetchVlans();
      setLoading(false);
      console.log("data fetched");
    };
    fetchData();
  }, []);
  return (
    <DataContext.Provider
      value={{ sites, setSites, loading, setLoading, vlans, setVlans }}>
      {children}
    </DataContext.Provider>
  );
};
