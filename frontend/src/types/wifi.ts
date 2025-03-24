export type Wifi = {
    id: number;
    ssid:string;
    password?: string;
    band: string[];
    security: string;
    description?: string;
}