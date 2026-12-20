import { setHireDate } from "@/domain/users/hire-date";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const PUT = apiHandler(routes["PUT /users/{id}/hire-date"], async ({ actor, params, body, run }) =>
  run(async (tx) => {
    await setHireDate(actor, tx, params.id, body.hireDate);
    return { id: params.id, hireDate: body.hireDate };
  }),
);
