import { Interface } from "./interface";

export default interface Host {
  id: number;
  hostname: string;
  label: number[];
  interface?: Interface[];
  description: string;
}
