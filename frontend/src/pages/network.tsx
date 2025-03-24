import { GlobalContext } from "@/contexts/global-context";
import DefaultLayout from "@/layouts/default";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader, Divider } from "@heroui/react";
import { useContext, useState } from "react";
import { IoArrowBackOutline } from "react-icons/io5";
import { useNavigate } from "react-router-dom";
import { FaNetworkWired } from "react-icons/fa";
import { TbNetwork } from "react-icons/tb";
import { FaWifi } from "react-icons/fa";
import { FaRegEyeSlash } from "react-icons/fa";
import { FaRegEye } from "react-icons/fa";
import HostTable from "@/components/host-table";

function Network() {
    const { selectedNetwork } = useContext(GlobalContext)!;
    let navigate = useNavigate();
    const [showPassword, setShowPassword] = useState(false);
    
    return (
      <DefaultLayout>
        <div className="flex items-center gap-4">
          <Button onPress={() => navigate("/site")}>
            <IoArrowBackOutline />
            Back
          </Button>
          <h2 className="font-bold">Network Detalis:</h2>
        </div>
        <div className="flex flex-wrap justify-start gap-4 mt-4">
          <Card className="py-4 min-w-72">
            <CardHeader className="flex-col items-start px-4 pt-2 pb-0">
              <div className="flex items-center gap-1 text-primary">
                <FaNetworkWired className="" />
                <h4 className="font-bold text-large">NET Info</h4>
              </div>
              <Divider className="mt-4" />
            </CardHeader>
            <CardBody className="px-4 py-2">
              <div className="flex items-center gap-1">
                <h6 className="font-bold">CIDR:</h6>
                <p>{selectedNetwork?.cidr}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Default Gateway:</h6>
                <p>{selectedNetwork?.gateway}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">VLAN ID:</h6>
                <p>{selectedNetwork?.vlan.vlanId}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Description:</h6>
                <p>{selectedNetwork?.description}</p>
              </div>
            </CardBody>
          </Card>

          <Card className="py-4 min-w-72">
            <CardHeader className="flex-col items-start px-4 pt-2 pb-0">
              <div className="flex items-center gap-1 text-primary">
                <FaWifi />
                <h4 className="font-bold text-large">WIFI Info</h4>
              </div>
              <Divider className="mt-4" />
            </CardHeader>
            <CardBody className="px-4 py-2">
              <div className="flex items-center gap-1">
                <h6 className="font-bold">SSID:</h6>
                <p>{selectedNetwork?.wifi.ssid}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Band:</h6>
                <p>{selectedNetwork?.wifi.band.join(", ")}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Security:</h6>
                <p>{selectedNetwork?.wifi.security}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Password:</h6>
                <p>
                  {showPassword
                    ? selectedNetwork?.wifi.password
                    : "*".repeat(selectedNetwork?.wifi.password?.length || 0)}
                </p>
                <div
                  onClick={() => {
                    setShowPassword(!showPassword);
                  }}
                  className="ml-2 cursor-pointer">
                  {showPassword ? <FaRegEyeSlash /> : <FaRegEye />}
                </div>
              </div>
            </CardBody>
          </Card>
          <Card className="py-4 min-w-72">
            <CardHeader className="flex-col items-start px-4 pt-2 pb-0">
              <div className="flex items-center gap-1 text-primary">
                <TbNetwork className="" />
                <h4 className="font-bold text-large">DHCP Info</h4>
              </div>
              <Divider className="mt-4" />
            </CardHeader>
            <CardBody className="px-4 py-2">
              <div className="flex items-center gap-1">
                <h6 className="font-bold">DHCP Range Start:</h6>
                <p>{selectedNetwork?.dhcp?.range.split("-")[0]}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">DHCP Range End:</h6>
                <p>{selectedNetwork?.dhcp?.range.split("-")[1]}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">DNS:</h6>
                <p>{selectedNetwork?.dhcp?.dns.join(", ")}</p>
              </div>
              <div className="flex items-center gap-1">
                <h6 className="font-bold">Lease Time:</h6>
                <p>{selectedNetwork?.dhcp?.leaseTime} m/s</p>
              </div>
            </CardBody>
          </Card>
            </div>
            <div className="mt-10">
                <HostTable />
                  </div>
      </DefaultLayout>
    );
}

export default Network;