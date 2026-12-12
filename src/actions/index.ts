import * as Sentry from "@sentry/astro";
import { defineAction } from "astro:actions";
import { RESEND_API_KEY, RESEND_AUDIENCE_ID } from "astro:env/server";
import { z } from "astro/zod";
import { Resend } from "resend";

export type SubscribeResult =
   { success: true } | { success: false; error: string };

const INVALID_EMAIL = "Please enter a valid email";
const FAILED = "Subscription failed. Please try again.";

export const server = {
   subscribe: defineAction({
      accept: "json",
      input: z.object({ email: z.string() }),
      handler: async ({ email }): Promise<SubscribeResult> => {
         if (!email || !email.includes("@")) {
            return { success: false, error: INVALID_EMAIL };
         }

         try {
            const resend = new Resend(RESEND_API_KEY);
            const { error } = await resend.contacts.create({
               email,
               audienceId: RESEND_AUDIENCE_ID,
               unsubscribed: false,
            });

            if (error) {
               if (error.name === "validation_error") {
                  return { success: false, error: INVALID_EMAIL };
               }
               Sentry.captureMessage("Unhandled subscription failure", {
                  extra: { error, email_address: email },
                  level: "warning",
               });
               return { success: false, error: FAILED };
            }

            return { success: true };
         } catch (e) {
            Sentry.captureException(e);
            return { success: false, error: FAILED };
         }
      },
   }),
};
