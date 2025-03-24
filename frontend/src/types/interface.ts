export type Host = {
    hostname: string;
    description?: string;
}
export type Interface = {
    ip: string;
    mac: string;
    name: string;
    tagged: boolean;
    host: Host;
    isVirtual: boolean;
}