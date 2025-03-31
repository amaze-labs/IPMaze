import PublicLayout from "@/layouts/pubblic";
import { Button, Form, Input } from "@heroui/react";
import { useNavigate } from "react-router-dom";

export default function Register() {
    const navigate = useNavigate();
    return (
      <PublicLayout>
        <Form className="w-full max-w-md">
          <h1 className="mb-2 text-2xl font-bold">IPMaze - Register</h1>
          <p className="mb-4 text-sm text-gray-500">
            Register your account to start using IPMaze.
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
            name="FullName"
            placeholder="Full Name"
            type="text"
            label="Full Name"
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
          <Input
            isRequired
            name="confirmPassword"
            placeholder="Confirm Password"
            type="password"
            label="Confirm Password"
            labelPlacement="outside"
          />
                <Input
                    className="w-56"
            type="file"
            name="avatar"
            label="Avatar Image"
            labelPlacement="outside"
          />
          <div className="flex items-center justify-end w-full gap-4 mt-4">
            <Button
              type="button"
              onPress={() => {
                navigate("/login");
              }}>
              Go to Login
            </Button>
            <Button color="primary" type="submit">
              Register
            </Button>
          </div>
        </Form>
      </PublicLayout>
    );
}
