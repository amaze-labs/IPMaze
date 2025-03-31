import { User } from "@/types/user";
import { createContext, ReactNode, useState } from "react";

type AuthContextType = {
    user: User | null;
    setUser: (user: User | null) => void;
    token: string | null;
    setToken: (token: string | null) => void;
    isAuthenticated: boolean;
    setIsAuthenticated: (isAuthenticated: boolean) => void;
    isLoading: boolean;
    setIsLoading: (isLoading: boolean) => void;
    error: string | null;
    setError: (error: string | null) => void;
    // login: (username: string, password: string) => Promise<void>;
    // logout: () => void;
    // register: (username: string, password: string) => Promise<void>;
    // resetPassword: (email: string) => Promise<void>;
    // updateProfile: (user: User) => Promise<void>;
    // deleteAccount: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const AuthProvider = ({ children }: { children: ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    const [token, setToken] = useState<string | null>(null);
    const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    // Implement login, logout, register, resetPassword, updateProfile, deleteAccount functions here

    return (
        <AuthContext.Provider value={{ user, setUser, token, setToken, isAuthenticated, setIsAuthenticated, isLoading, setIsLoading, error, setError }}>
            {children}
        </AuthContext.Provider>
    );
}

export { AuthContext, AuthProvider };
