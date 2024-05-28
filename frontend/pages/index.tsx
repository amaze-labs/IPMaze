import { Button, Center, Group } from "@mantine/core";
import { Header } from "../components/Header";
import { Footer } from "../components/Footer/Footer";
import { Table } from "../components/Table/Table";
import { Navbar } from "../components/NavBar/Navbar";

export default function IndexPage() {
  return (
    <>
      <div style={{ display: "flex" }}>
        <div>
          <Navbar />
        </div>
        <div
          style={{
            padding: "30px",
          }}>
          <div>
            <Table />
          </div>
        </div>
      </div>
    </>
  );
}
