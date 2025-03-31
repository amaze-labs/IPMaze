export type User = {
    id: number;
    username: string;
    password_hash: string;
    full_name?: string;
    avatar_base64?: string;
}