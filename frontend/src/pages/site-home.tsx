import { GlobalContext } from "@/context/global-context";
import DefaultLayout from "@/layouts/default";
import { useContext } from "react";
import {Card, CardHeader, CardFooter, Image, Button} from "@heroui/react"

export default function SiteHomePage() {
  const site = useContext(GlobalContext)?.selectedSite ?? { name: "Unknown" };

  return (
    <DefaultLayout>
      <div className="max-w-[1200px] gap-4 grid grid-cols-12 grid-rows-1 px-8">
        <Card
          isFooterBlurred
          className="w-full h-[300px] col-span-12 sm:col-span-3">
          <CardHeader className="absolute z-10 flex-col items-start top-1">
            <h4 className="text-2xl font-medium text-black">Home</h4>
          </CardHeader>
          <Image
            removeWrapper
            alt="Card example background"
            className="z-0 object-cover w-full h-full scale-125 -translate-y-6"
            src="https://heroui.com/images/card-example-6.jpeg"
          />
          <CardFooter className="absolute bottom-0 z-10 bg-black/40 overflow-y-auto max-h-[100px] p-2">
            <p className="text-tiny text-white/60">
              Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do
              eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut
              enim ad minim veniam, quis nostrud exercitation ullamco laboris
              nisi ut aliquip ex ea commodo consequat.
            </p>
          </CardFooter>
        </Card>
        <Card
          isFooterBlurred
          className="w-full h-[300px] col-span-12 sm:col-span-3 bg-default-200 dark:bg-default-700 rounded-lg shadow-md">
          <CardHeader className="z-10 p-4">
            <h4 className="text-2xl font-medium text-default-900 dark:text-default-100">
              IPAM Stats
            </h4>
          </CardHeader>
          <div className="z-10 flex flex-col gap-4 px-4 pb-4">
            <div>
              <p className="text-sm font-medium text-default-900 dark:text-default-100">
                Total Subnets
              </p>
              <div className="w-full bg-default-300 dark:bg-default-600 rounded-full h-2.5">
                <div
                  className="bg-blue-600 h-2.5 rounded-full"
                  style={{ width: "80%" }}></div>
              </div>
              <p className="mt-1 text-xs text-default-600 dark:text-default-400">
                120 Subnets
              </p>
            </div>
            <div>
              <p className="text-sm font-medium text-default-900 dark:text-default-100">
                Allocated IPs
              </p>
              <div className="w-full bg-default-300 dark:bg-default-600 rounded-full h-2.5">
                <div
                  className="bg-green-600 h-2.5 rounded-full"
                  style={{ width: "75%" }}></div>
              </div>
              <p className="mt-1 text-xs text-default-600 dark:text-default-400">
                450 Allocated
              </p>
            </div>
            <div>
              <p className="text-sm font-medium text-default-900 dark:text-default-100">
                Free IPs
              </p>
              <div className="w-full bg-default-300 dark:bg-default-600 rounded-full h-2.5">
                <div
                  className="bg-red-600 h-2.5 rounded-full"
                  style={{ width: "25%" }}></div>
              </div>
              <p className="mt-1 text-xs text-default-600 dark:text-default-400">
                150 Free
              </p>
            </div>
          </div>
        </Card>
        <Card
          isFooterBlurred
          className="w-full h-[300px] col-span-12 sm:col-span-6">
          <Image
            removeWrapper
            alt="Relaxing app background"
            className="z-0 object-cover w-full h-full"
            src="https://t4.ftcdn.net/jpg/02/51/54/73/360_F_251547358_93NBuqZFbTl1hKgJdbu0ES2VK1ELkoYk.jpg"
          />
          <CardFooter className="absolute bottom-0 z-10 bg-black/40 border-t-1 border-default-600 dark:border-default-100">
            <div className="flex items-center flex-grow gap-2">
              <div className="flex flex-col">
                <p className="text-tiny text-white/60">Via AAAA, Azzate, VA</p>
                <p className="text-tiny text-white/60">45.487, 9.185</p>
              </div>
            </div>
          </CardFooter>
        </Card>
      </div>
    </DefaultLayout>
  );
}
