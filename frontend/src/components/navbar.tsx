import { Kbd } from "@heroui/kbd";
import { Link } from "@heroui/link";
import { Input } from "@heroui/input";
import { Navbar as HeroUINavbar, NavbarBrand, NavbarContent, NavbarItem } from "@heroui/navbar";
import {Dropdown, DropdownTrigger, DropdownMenu, DropdownItem, DropdownSection, Avatar } from "@heroui/react";
import { useState, useEffect } from "react";
import { SunIcon, MoonIcon } from "@heroicons/react/24/outline"; // Correct import path for Heroicons v2 outline icons
import { NavLink } from "react-router-dom";

export const Navbar = () => {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const isDarkMode = localStorage.getItem("theme") === "dark";
    setIsDark(isDarkMode);
    if (isDarkMode) {
      document.body.classList.add("dark", "text-foreground", "bg-background");
    }
  }, []);

  const toggleTheme = () => {
    const isCurrentlyDark = document.body.classList.contains("dark");
    if (isCurrentlyDark) {
      document.body.classList.remove("dark", "text-foreground", "bg-background");
      localStorage.setItem("theme", "light");
      setIsDark(false);
    } else {
      document.body.classList.add("dark", "text-foreground", "bg-background");
      localStorage.setItem("theme", "dark");
      setIsDark(true);
    }
  };

  const searchInput = (
    <Input
      aria-label="Search"
      classNames={{
        inputWrapper: "bg-default-100",
        input: "text-sm",
      }}
      endContent={
        <Kbd keys={["command"]}>
          K
        </Kbd>
      }
      labelPlacement="outside"
      placeholder="Search..."
      type="search"
    />
  );

  return (
    <HeroUINavbar maxWidth="xl" position="sticky" isBordered>
      <NavbarContent className="basis-1/5 sm:basis-full" justify="start">
        <NavbarBrand className="gap-3 max-w-fit">
          <NavLink
            className="flex items-center justify-start gap-1"
            color="foreground"
            to="/">
            <p className="font-bold text-inherit">IPMaze</p>
          </NavLink>
        </NavbarBrand>
      </NavbarContent>

      <NavbarContent className="">
        <NavbarItem className="w-full">{searchInput}</NavbarItem>
      </NavbarContent>

      <NavbarContent justify="end">
        <NavbarItem>
          <UserBadge toggleTheme={toggleTheme} isDark={isDark} />
        </NavbarItem>
      </NavbarContent>
    </HeroUINavbar>
  );
};



export const PlusIcon = (props: any) => {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      focusable="false"
      height="1em"
      role="presentation"
      viewBox="0 0 24 24"
      width="1em"
      {...props}>
      <g
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.5}>
        <path d="M6 12h12" />
        <path d="M12 18V6" />
      </g>
    </svg>
  );
};

interface UserBadgeProps {
  toggleTheme: () => void;
  isDark: boolean;
}

export function UserBadge({ toggleTheme, isDark }: UserBadgeProps) {
  return (
    <div className="flex items-center gap-4">
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Avatar
            isBordered
            as="button"
            className="transition-transform"
            src="https://i.pravatar.cc/150?u=a042581f4e29026704d"
          />
        </DropdownTrigger>
        <DropdownMenu aria-label="Profile Actions" variant="flat">
          <DropdownSection showDivider aria-label="Preferences">
            <DropdownItem
              key="site"
              endContent={<PlusIcon className="text-large" />}>
              New Site
            </DropdownItem>
          </DropdownSection>
          <DropdownSection showDivider aria-label="Preferences">
            <DropdownItem
              key="theme"
              onPress={toggleTheme}
              endContent={
                isDark ? (
                  <SunIcon className="w-5 h-5" />
                ) : (
                  <MoonIcon className="w-5 h-5" />
                )
              }>
              Theme
            </DropdownItem>
            <DropdownItem key="settings">Settings</DropdownItem>
            <DropdownItem key="help">Help</DropdownItem>
          </DropdownSection>
          <DropdownSection aria-label="logout">
            <DropdownItem key="logout" color="danger">
              Log Out{" "}
            </DropdownItem>
          </DropdownSection>
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}
