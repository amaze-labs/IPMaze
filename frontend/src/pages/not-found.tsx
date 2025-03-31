import PublicLayout from "@/layouts/pubblic";

export default function NotFoundPage() {
    return (
      <PublicLayout>
        <div className="flex flex-col items-center justify-center">
          <h1 className="text-4xl font-bold">404 - Page Not Found</h1>
          <p className="mt-4">
            Sorry, the page you are looking for does not exist.
          </p>
        </div>
      </PublicLayout>
    );
}