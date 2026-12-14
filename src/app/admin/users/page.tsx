import { redirect } from "next/navigation";

/** Moved to /settings/users. */
export default function OldUsersPage() {
  redirect("/settings/users");
}
