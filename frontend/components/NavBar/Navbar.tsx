import { useState } from "react";
import { Group, Code, SegmentedControl } from "@mantine/core";
import { IconSettings, IconLogout } from "@tabler/icons-react";
import {
  FaLocationArrow,
  FaNetworkWired,
  FaServer,
  FaTag,
  FaWifi,
} from "react-icons/fa6";
import { BiNetworkChart } from "react-icons/bi";
import { MantineLogo } from "@mantinex/mantine-logo";
import classes from "./navbar.module.css";
import Link from "next/link";
import { usePathname } from "next/navigation";

const mainMenu = [
  { link: "/", label: "Site", icon: FaLocationArrow },
  { link: "/network", label: "Network", icon: FaNetworkWired },
  { link: "/host", label: "Host", icon: FaServer },
  { link: "/vlan", label: "VLAN", icon: BiNetworkChart },
  { link: "/wifi", label: "Wifi", icon: FaWifi },
];

const secondMenu = [{ link: "", label: "Label", icon: FaTag }];

export function Navbar() {
  const [active, setActive] = useState(usePathname());
  const [section, setSection] = useState<"edit" | "view">("edit");
  console.log(active);

  const renderLinks = (menu: { link: string; label: string; icon: any }[]) => {
    return menu.map((item) => (
      <Link
        className={classes.link}
        data-active={item.link === active || undefined}
        href={item.link}
        key={item.label}
        onClick={(event) => {
          setActive(item.label);
        }}>
        <item.icon className={classes.linkIcon} />
        <span>{item.label}</span>
      </Link>
    ));
  };

  const mainLinks = renderLinks(mainMenu);
  const secondLinks = renderLinks(secondMenu);

  return (
    <nav className={classes.navbar}>
      <div className={classes.navbarMain}>
        <Group className={classes.header} justify="space-between">
          <img
            src="./icon.jpg"
            alt="icon"
            width={50}
            height={50}
            style={{ borderRadius: "25%" }}
          />
          <Code fw={700}>v1.0.0</Code>
        </Group>
        <div className={classes.switch}>
          <SegmentedControl
            value={section}
            onChange={(value: any) => setSection(value)}
            transitionTimingFunction="ease"
            fullWidth
            data={[
              { label: "Edit", value: "edit" },
              { label: "View", value: "view" },
            ]}
          />
        </div>
        <div className={classes.links}>{mainLinks}</div>
        <div className={classes.divider} />
        <div className={classes.links}>{secondLinks}</div>
      </div>

      <div className={classes.footer}>
        <a
          href="#"
          className={classes.link}
          onClick={(event) => event.preventDefault()}>
          <IconSettings className={classes.linkIcon} stroke={1.5} />
          <span>Settings</span>
        </a>

        <a
          href="#"
          className={classes.link}
          onClick={(event) => event.preventDefault()}>
          <IconLogout className={classes.linkIcon} stroke={1.5} />
          <span>Logout</span>
        </a>
      </div>
    </nav>
  );
}
