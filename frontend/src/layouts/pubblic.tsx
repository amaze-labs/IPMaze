import { Link } from "@heroui/link";


export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex flex-col h-screen">
      <main className="flex justify-center w-full h-screen mt-10 items-top">
        {children}
      </main>
      <footer className="flex items-center justify-center w-full py-3">
        <Link
          isExternal
          className="flex items-center gap-1 text-current"
          href="https://github.com"
          title="github.com">
          <span className="text-default-600">Powered by</span>
          <p className="text-primary">IPMaze Team</p>
        </Link>
      </footer>
    </div>
  );
}
