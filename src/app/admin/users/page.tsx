import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { formatIst } from "@/features/dashboard/format";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ROLE_LABEL, can, toRole } from "@/lib/roles";
import { AdminTabs } from "../admin-tabs";
import { ActiveToggle } from "./active-toggle";
import { SetPassword } from "./set-password";
import { RoleSelect } from "./role-select";

export const metadata: Metadata = { title: "Users · Lemonn Newsroom" };

async function UsersList() {
  const me = await requireUser("/admin/users");
  if (!can(me.role, "users:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can see and manage accounts.
      </p>
    );
  const users = await db().user.findMany({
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
    <section className="surface-raised overflow-hidden rounded-lg border border-border bg-card">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[48rem] text-left text-sm">
          <thead className="bg-muted text-xs text-muted-foreground">
            <tr>
              {["Account", "Role", "Activity", "Status", "Actions"].map((h) => (
                <th key={h} scope="col" className="px-5 py-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.map((u) => {
              const role = toRole(u.role);
              const active = !u.deactivatedAt;
              const self = u.id === me.id;
              return (
                <tr key={u.id} className={active ? "align-top" : "align-top text-muted-foreground"}>
                  <td className="px-5 py-3">
                    <span className="font-medium">{u.name}</span>
                    <span className="block text-xs break-all text-muted-foreground">{u.email}</span>
                  </td>
                  <td className="px-5 py-3">
                    {self ? (
                      // Own role is fixed here, so there is always an admin.
                      <Badge variant="success" title="Another admin can change your role">
                        {ROLE_LABEL[role]} (you)
                      </Badge>
                    ) : (
                      <RoleSelect userId={u.id} name={u.name} role={role} />
                    )}
                  </td>
                  <td className="px-5 py-3 text-muted-foreground">
                    {u.sessions[0]
                      ? `Active ${formatIst(u.sessions[0].lastSeenAt.toISOString())}`
                      : "Not signed in"}
                    <span className="block text-xs">
                      Signed up {formatIst(u.createdAt.toISOString())}
                    </span>
                  </td>
                  <td className="px-5 py-3">
                    {active ? (
                      <Badge variant="success">Active</Badge>
                    ) : (
                      <>
                        <Badge variant="neutral">Deactivated</Badge>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {formatIst(u.deactivatedAt!.toISOString())}
                        </span>
                      </>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    {self ? (
                      <span className="text-xs text-muted-foreground">
                        Change your password on Account
                      </span>
                    ) : (
                      <div className="flex flex-wrap items-start gap-2">
                        <SetPassword userId={u.id} name={u.name} />
                        <ActiveToggle userId={u.id} name={u.name} active={active} />
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function UsersPage() {
  return (
    <AppShell>
      <AdminTabs active="/admin/users" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Users</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Everyone with an account. New accounts are read-only. Pick a role to change it; it applies
          on their next page load. Admin: everything, including this page. Team: run research and
          edit articles. Read-only: view only. Someone locked out? Set them a new password and tell
          them what it is. Someone left? Deactivate them: they are signed out at once and cannot
          sign in, and their runs and articles keep their name.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading users…</p>}>
        <UsersList />
      </Suspense>
    </AppShell>
  );
}
