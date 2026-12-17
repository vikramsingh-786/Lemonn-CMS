import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { formatIst } from "@/features/dashboard/format";
import { requireUser } from "@/lib/auth";
import { AUTOPILOT_EMAIL } from "@/features/articles/autopilot-settings";
import { db } from "@/lib/db";
import { ROLE_LABEL, can, toRole } from "@/lib/roles";
import { SettingsTabs } from "../settings-tabs";
import { ActiveToggle } from "./active-toggle";
import { AddUser } from "./add-user";
import { SetPassword } from "./set-password";
import { RoleSelect } from "./role-select";

export const metadata: Metadata = { title: "Users · Lemonn Newsroom" };

async function UsersList() {
  const me = await requireUser("/settings/users");
  if (!can(me.role, "users:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can see and manage accounts.
      </p>
    );
  const users = await db().user.findMany({
    // The autopilot's account (autopilot.ts) can't sign in and isn't managed here.
    where: { email: { not: AUTOPILOT_EMAIL } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      deactivatedAt: true,
      createdAt: true,
      sessions: { orderBy: { lastSeenAt: "desc" }, take: 1, select: { lastSeenAt: true } },
    },
  });
  return (
    <>
      <AddUser />
      <section className="surface-raised overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[60rem] text-left text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">
                  Name
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Email
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Role
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Added
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Last active
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Password
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {users.map((u) => {
                const role = toRole(u.role);
                const active = !u.deactivatedAt;
                return (
                  <tr key={u.id} className={active ? undefined : "text-muted-foreground"}>
                    <td className="px-5 py-3 font-medium">{u.name}</td>
                    <td className="px-5 py-3 break-all text-muted-foreground">{u.email}</td>
                    <td className="px-5 py-3">
                      {u.id === me.id ? (
                        // Own role is fixed here, so there is always an admin.
                        <Badge variant="success" title="Another admin can change your role">
                          {ROLE_LABEL[role]} (you)
                        </Badge>
                      ) : (
                        <RoleSelect userId={u.id} name={u.name} role={role} />
                      )}
                    </td>
                    <td className="px-5 py-3 text-muted-foreground">
                      {formatIst(u.createdAt.toISOString())}
                    </td>
                    <td className="px-5 py-3 text-muted-foreground">
                      {u.sessions[0]
                        ? formatIst(u.sessions[0].lastSeenAt.toISOString())
                        : "Not signed in"}
                    </td>
                    <td className="px-5 py-3">
                      {u.id === me.id ? (
                        <span className="text-xs text-muted-foreground">Change on Account</span>
                      ) : (
                        <SetPassword userId={u.id} name={u.name} />
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {active ? (
                          <Badge variant="success">Active</Badge>
                        ) : (
                          <Badge variant="neutral">
                            Deactivated {formatIst(u.deactivatedAt!.toISOString())}
                          </Badge>
                        )}
                        {u.id !== me.id && (
                          <ActiveToggle userId={u.id} name={u.name} active={active} />
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export default function UsersPage() {
  return (
    <AppShell>
      <SettingsTabs active="/settings/users" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Users</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Everyone with an account. There is no self sign-up: add people with Add user and tell them
          their temporary password. Pick a role to change it; it applies on their next page load.
          Admin: everything, including this page. Team: run research and edit articles. Read-only:
          view only. Someone locked out? Set them a new password and tell them what it is. Someone
          left? Deactivate them: they are signed out at once and cannot sign in, and their runs and
          articles keep their name.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading users…</p>}>
        <UsersList />
      </Suspense>
    </AppShell>
  );
}
