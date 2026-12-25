// What e2e/run.sh runs beside Purchasing, in a container of its own: the tests' fake HR, which answers in the shapes HR's
// openapi.json gives (server/siblings.json), and a mail server that keeps what it is sent and shows it at /mail.
import { createServer as http } from "node:http";
import { createServer as tcp } from "node:net";
import { hrDepartment, hrEmployee, startFakes } from "../server/fakes.ts";

const fakes = await startFakes({ port: 4100, host: "0.0.0.0" });
const sales = { id: "sales", name: "Sales" };
fakes.state.hr.departments = [hrDepartment("sales", "Sales")];
fakes.state.hr.employees = [
  hrEmployee({ id: "e1", name: "Emily Stone", workEmail: "emily@example.com", department: sales }),
  hrEmployee({ id: "e2", name: "Ali Demir", workEmail: "ali@example.com", department: sales, manager: { id: "e1", name: "Emily Stone" } }),
];

const mails: Array<{ to: string; data: string }> = [];
tcp((s) => {
  let to = "";
  let data: string[] | null = null;
  let rest = "";
  const say = (line: string) => s.write(`${line}\r\n`);
  s.on("error", () => {});
  s.on("data", (chunk) => {
    const lines = (rest + chunk.toString("utf8")).split("\r\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (data) {
        if (line !== ".") data.push(line);
        else {
          mails.push({ to, data: data.join("\n") });
          data = null;
          say("250 kept");
        }
      } else if (/^RCPT TO:/i.test(line)) {
        to = /<([^>]*)>/.exec(line)?.[1] ?? "";
        say("250 ok");
      } else if (/^DATA/i.test(line)) {
        data = [];
        say("354 go on");
      } else if (/^QUIT/i.test(line)) {
        say("221 bye");
        s.end();
      } else say("250 ok");
    }
  });
  say("220 stub mail");
}).listen(4125, "0.0.0.0");
http((_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ mails, problems: fakes.state.problems }))).listen(4101, "0.0.0.0");
console.log("stub HR and mail ready");
