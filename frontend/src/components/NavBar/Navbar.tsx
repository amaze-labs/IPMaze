import { useContext, useState } from "react";
import {
  Group,
  Code,
  SegmentedControl,
  UnstyledButton,
  Flex,
} from "@mantine/core";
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

import { Link, UNSAFE_LocationContext } from "react-router-dom";
import { useGuiContext } from "../../context/GuiContext";

const icon_size = 26;
const margin_right = 20;
const border_color =
  "1px solid light-dark(var(--mantine-color-gray-3), var(--mantine-color-dark-4))";

const label_color = "var(--mantine-color-gray-5)";

const mainMenu = [
  {
    link: "/",
    label: "Site",
    icon: (
      <FaLocationArrow size={icon_size} style={{ marginRight: margin_right }} />
    ),
  },
  {
    link: "/network",
    label: "Network",
    icon: (
      <FaNetworkWired size={icon_size} style={{ marginRight: margin_right }} />
    ),
  },
  {
    link: "/host",
    label: "Host",
    icon: <FaServer size={icon_size} style={{ marginRight: margin_right }} />,
  },
  {
    link: "/vlan",
    label: "VLAN",
    icon: (
      <BiNetworkChart size={icon_size} style={{ marginRight: margin_right }} />
    ),
  },
  {
    link: "/wifi",
    label: "Wifi",
    icon: <FaWifi size={icon_size} style={{ marginRight: margin_right }} />,
  },
];

const secondMenu = [
  {
    link: "/label",
    label: "Label",
    icon: <FaTag size={icon_size} style={{ marginRight: margin_right }} />,
  },
];

export function Navbar() {
  const { mode, setMode } = useGuiContext();
  const renderLinks = (menu: { link: string; label: string; icon: any }[]) => {
    return menu.map((item, index) => (
      <div key={index} style={{ padding: 10 }}>
        <Link
          style={{
            display: "flex",
            justifyContent: "start",
            alignItems: "center",
            fontSize: 16,
            textDecoration: "none",
            color: label_color,
          }}
          key={index}
          to={item.link}>
          {item.icon}
          <span>{item.label}</span>
        </Link>
      </div>
    ));
  };

  return (
    <nav
      style={{
        width: 280,
        borderRight: border_color,
        height: "100vh",
        padding: 20,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}>
      <div>
        <Group
          justify="space-between"
          style={{
            borderBottom: border_color,
            paddingBottom: 20,
            marginBottom: 15,
          }}>
          <MantineLogo size={28} />
          <Code fw={700}>v1.0</Code>
        </Group>
        <div
          style={{
            borderBottom: border_color,
            paddingBottom: 15,
            marginBottom: 15,
          }}>
          <SegmentedControl
            value={mode}
            onChange={(value) => setMode(value as "edit" | "view")}
            transitionTimingFunction="ease"
            fullWidth
            data={[
              { label: "Edit", value: "edit" },
              { label: "View", value: "view" },
            ]}
          />
        </div>
        <div>{renderLinks(mainMenu)}</div>
        <hr
          style={{
            border: border_color,
            marginTop: 15,
            marginBottom: 15,
          }}
        />
        <div>{renderLinks(secondMenu)}</div>
      </div>

      <div
        style={{
          color: label_color,
          borderTop: border_color,
          paddingTop: 20,
        }}>
        <div
          style={{
            fontSize: 16,
          }}>
          <UnstyledButton
            style={{
              padding: 10,
              display: "flex",
              justifyContent: "start",
              alignItems: "center",
            }}
            onClick={(event) => event.preventDefault()}>
            <IconSettings
              size={icon_size}
              style={{ marginRight: margin_right }}
            />
            <span>Settings</span>
          </UnstyledButton>
        </div>
        <div style={{ marginTop: "auto" }}>
          <UnstyledButton
            style={{
              padding: 10,
              display: "flex",
              justifyContent: "start",
              alignItems: "center",
            }}
            onClick={(event) => event.preventDefault()}>
            <IconLogout
              size={icon_size}
              style={{ marginRight: margin_right }}
            />
            <span>Logout</span>
          </UnstyledButton>
        </div>
      </div>
    </nav>
  );
}
