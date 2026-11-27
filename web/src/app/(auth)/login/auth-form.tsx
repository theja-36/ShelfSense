"use client";

import { useActionState, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { magicLink, signIn, signUp, type AuthState } from "../actions";

const initial: AuthState = {};
type Mode = "signin" | "signup" | "link";

export function AuthForm({ next }: { next: string }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [inState, inAction, inPending] = useActionState(signIn, initial);
  const [upState, upAction, upPending] = useActionState(signUp, initial);
  const [lnState, lnAction, lnPending] = useActionState(magicLink, initial);
  const [state, action, pending] = mode === "signin" ? [inState, inAction, inPending] : mode === "signup" ? [upState, upAction, upPending] : [lnState, lnAction, lnPending];

  return (
    <div>
      <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)} className="mb-5">
        <TabsList className="w-full"><TabsTrigger value="signin">Sign in</TabsTrigger><TabsTrigger value="signup">Create account</TabsTrigger><TabsTrigger value="link">Email link</TabsTrigger></TabsList>
      </Tabs>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" name="email" type="email" autoComplete="email" required className="h-10" aria-invalid={!!state.error} aria-describedby="auth-feedback" />
        </div>
        {mode !== "link" && (
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} required minLength={10} className="h-10" aria-invalid={!!state.error} aria-describedby="auth-feedback" />
            {mode === "signup" && <p className="text-xs text-muted-foreground">At least 10 characters.</p>}
          </div>
        )}
        <div id="auth-feedback" aria-live="polite" className="min-h-5 text-sm">
          {state.error && <p className="text-[var(--score-low)]" role="alert">{state.error}</p>}
          {state.message && <p className="text-[var(--score-great)]">{state.message}</p>}
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : mode === "link" ? <Mail /> : null}
          {mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Email me a sign-in link"}
        </Button>
      </form>
    </div>
  );
}
