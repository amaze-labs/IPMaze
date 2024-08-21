import "@mantine/core/styles.css";
import Head from "next/head";
import { MantineProvider } from "@mantine/core";
import { theme } from "../theme";
import { Navbar } from "../components/NavBar/Navbar";

export default function App({ Component, pageProps }: any) {
  return (
    <MantineProvider theme={theme} defaultColorScheme={"dark"}>
      <Head>
        <title>IPMaze</title>
        <meta
          name="viewport"
          content="minimum-scale=1, initial-scale=1, width=device-width, user-scalable=no"
        />
        <link rel="shortcut icon" href="/favicon.svg" />
      </Head>
      <div style={{ display: "flex" }}>
        <div>
          <Navbar />
        </div>
        <div
          style={{
            padding: "35px",
            paddingRight: "100px",
            width: "calc(100% - 300px)",
          }}>
          <div>
            <Component {...pageProps} />
          </div>
        </div>
      </div>
    </MantineProvider>
  );
}
