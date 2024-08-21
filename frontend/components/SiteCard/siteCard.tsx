import {
  ThemeIcon,
  Progress,
  Text,
  Group,
  Badge,
  Paper,
  rem,
} from "@mantine/core";
import { IconHome, IconSwimming } from "@tabler/icons-react";
import classes from "./siteCard.module.css";
import { Site } from "../../types/site";

const stats = [
  { value: "4", label: "N of Networks" },
  { value: "4", label: "N of VLANs" },
  { value: "2", label: "N of Wifi" },
  { value: "2", label: "N of Hosts" },
];
export function SiteCard({ site }: { site: Site }) {
  return (
    <Paper radius="md" withBorder className={classes.card} m={20} w={300}>
      <ThemeIcon className={classes.icon} size={60} radius={60}>
        <IconHome style={{ width: rem(32), height: rem(32) }} stroke={1.5} />
      </ThemeIcon>

      <Text ta="center" fw={700} className={classes.title}>
        {site.name}
      </Text>
      <Text c="dimmed" ta="center" fz="sm">
        {site.address}
      </Text>

      <Group justify="space-between" mt="xs">
        <Text fz="sm" c="dimmed">
          IP Usage
        </Text>
        <Text fz="sm" c="dimmed">
          62%
        </Text>
      </Group>

      <Progress value={62} mt={5} />

      <Group justify="flex-end" mt="md">
        {/* <Badge color="green" size="sm">
          TBD
        </Badge> */}
      </Group>
      <Group justify="space-evenly" wrap="wrap" mt="md">
        {stats.map((stat) => (
          <Group key={stat.label} align="center" display={"block"}>
            <Text ta="center" fz="sm" c="dimmed">
              {stat.label}
            </Text>
            <Text ta="center" fz="sm" fw={700} ml={5}>
              {stat.value}
            </Text>
          </Group>
        ))}
      </Group>
    </Paper>
  );
}
