import PublicLayout from "@/layouts/pubblic";
import { Button, Form, Input } from "@heroui/react";
import { useNavigate } from "react-router-dom";

export default function Login() {
    const navigate = useNavigate();
    return (
      <PublicLayout>
        <Form className="w-full max-w-md">
          <h1 className="mb-2 text-2xl font-bold">IPMaze - Login</h1>
          <p className="mb-4 text-sm text-gray-500">
            Please enter your username and password to login.
          </p>
          <Input
            isRequired
            name="username"
            placeholder="Username"
            type="text"
            label="Username"
            labelPlacement="outside"
          />
          <Input
            isRequired
            name="password"
            placeholder="Password"
            type="password"
            label="Password"
            labelPlacement="outside"
          />
          <div className="flex items-center justify-end w-full gap-4 mt-4">
            <Button
              type="button"
              onPress={() => {
                navigate("/register");
              }}>
              Go to Register
            </Button>
            <Button color="primary" type="submit">
              Login
            </Button>
          </div>
        </Form>
      </PublicLayout>
    );
}