import { Interface } from "./interface";

export interface Host {
  id: number;
  hostname: string;
  label: number[];
  interface?: Interface[];
  description: string;
}
