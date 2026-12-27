import mailbox from "../../worker/index";

export const onRequest: PagesFunction = context => mailbox.fetch!(context.request, context.env as never, context as never);
