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
      // Called from the footer form with its FormData. A malformed address
      // fails this schema and reaches the client as an input error.
      accept: "form",
      input: z.object({ email: z.email() }),
      handler: async ({ email }): Promise<SubscribeResult> => {
         try {
            const resend = new Resend(RESEND_API_KEY);
            const { error } = await resend.contacts.create({
               email,
               // Resend turned audiences into segments and kept their IDs, so
               // RESEND_AUDIENCE_ID is the newsletter segment's ID.
               segments: [{ id: RESEND_AUDIENCE_ID }],
               unsubscribed: false,
            });

            if (error) {
               // Log every failure, validation errors included: Resend
               // reports an invalid API key as a validation_error too.
               // Resend's error is a plain object, so wrap it in an Error to
               // give Workers Issues a stack trace. Keep the subscriber's
               // address out of the logs.
               console.error(new Error(`Subscription failed: ${error.name}`), {
                  statusCode: error.statusCode,
                  message: error.message.replaceAll(email, "[email]"),
               });
               return {
                  success: false,
                  error:
                     error.name === "validation_error" ? INVALID_EMAIL : FAILED,
               };
            }

            return { success: true };
         } catch (e) {
            console.error(e);
            return { success: false, error: FAILED };
         }
      },
   }),
};
