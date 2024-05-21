import { Button, Center, Group } from "@mantine/core";
import { Header } from "../components/Header";
import { Footer } from "../components/Footer/Footer";
import { Table } from "../components/Table/Table";

export default function IndexPage() {
  return (
    <>
      <Header />
      <Center>
        <div style={{ maxWidth: "1200px" }}>
          <Table />
        </div>
      </Center>
    </>
  );
}
