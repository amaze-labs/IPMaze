import { Button } from "@heroui/button";
import { Kbd } from "@heroui/kbd";
import { Link } from "@heroui/link";
import { Input } from "@heroui/input";
import {
  Navbar as HeroUINavbar,
  NavbarBrand,
  NavbarContent,
  NavbarItem,
} from "@heroui/navbar";

import { siteConfig } from "@/config/site";

export const Navbar = () => {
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
          <Link
            className="flex items-center justify-start gap-1"
            color="foreground"
            href="/">
            <p className="font-bold text-inherit">IPMaze</p>
          </Link>
        </NavbarBrand>
      </NavbarContent>

      
      <NavbarContent className="">
        <NavbarItem className="w-full">{searchInput}</NavbarItem>
      </NavbarContent>

      <NavbarContent
        justify="end">
        <NavbarItem>
          <Button
            isExternal
            as={Link}
            className="text-sm font-normal"
            href={siteConfig.links.sponsor}
            variant="flat">
            Settings
          </Button>
        </NavbarItem>
      </NavbarContent>
    </HeroUINavbar>
  );
};
