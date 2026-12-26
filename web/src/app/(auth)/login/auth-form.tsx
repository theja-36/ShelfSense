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
      <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)} className="mb-6">
        <TabsList className="h-10 w-full"><TabsTrigger value="signin">Sign in</TabsTrigger><TabsTrigger value="signup">Create account</TabsTrigger><TabsTrigger value="link">Email link</TabsTrigger></TabsList>
      </Tabs>
      <form action={action} className="space-y-5" noValidate>
        <input type="hidden" name="next" value={next} />
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input id="email" name="email" type="email" autoComplete="email" required className="h-11" aria-invalid={!!state.error} aria-describedby="auth-feedback" />
        </div>
        {mode !== "link" && (
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} required minLength={10} className="h-11" aria-invalid={!!state.error} aria-describedby="auth-feedback" />
            {mode === "signup" && <p className="text-[13px] text-muted-foreground">At least 10 characters</p>}
          </div>
        )}
        {mode === "link" && <p className="text-[13px] leading-5 text-muted-foreground">We email you a one-time link. No password needed</p>}
        <div id="auth-feedback" aria-live="polite" className="min-h-5 text-[14px] leading-5">
          {state.error && <p className="text-[var(--destructive)]" role="alert">{state.error}</p>}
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
