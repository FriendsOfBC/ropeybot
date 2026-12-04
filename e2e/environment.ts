import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MongoDBContainer } from "@testcontainers/mongodb";
import { hash } from "bcryptjs";
import { MongoClient } from "mongodb";
import {
    GenericContainer,
    Network,
    type StartedNetwork,
    type StartedTestContainer,
    Wait,
} from "testcontainers";

const DATABASE_NAME = "BondageClubDatabase";
const MONGO_PORT = 27017;
const SERVER_PORT = 4288;
const WEB_PORT = 80;

export const ROOM_NAME = "Test Room";
export const PLAYER = {
    accountName: "alice",
    name: "Alice",
    password: "testpassword",
    memberNumber: 2,
};
const BOT = {
    accountName: "e2ebot",
    name: "E2E Bot",
    password: "testpassword",
    memberNumber: 1,
};

type AccountSeed = {
    accountName: string;
    memberNumber: number;
    name: string;
    password: string;
};

export class TestEnvironment {
    public serverUrl = "";
    public webUrl = "";

    private bot?: ChildProcessWithoutNullStreams;
    private botOutput = "";
    private configDirectory = "";
    private mongo?: StartedTestContainer;
    private network?: StartedNetwork;
    private server?: StartedTestContainer;
    private web?: StartedTestContainer;

    public async start(): Promise<void> {
        this.network = await new Network().start();

        this.mongo = await new MongoDBContainer("mongo:8.0")
            .withNetwork(this.network)
            .withNetworkAliases("mongo")
            .withTmpFs({ "/data/db": "rw" })
            .start();

        await this.seedAccounts();

        this.server = await new GenericContainer(
            "ghcr.io/elliethepink/bondage-club-server:master",
        )
            .withNetwork(this.network)
            .withNetworkAliases("bc-server")
            .withEnvironment({
                DATABASE_NAME,
                DATABASE_URL: `mongodb://mongo:${MONGO_PORT}/${DATABASE_NAME}`,
                PORT: String(SERVER_PORT),
            })
            .withExposedPorts(SERVER_PORT)
            .withWaitStrategy(
                Wait.forLogMessage(/Bondage Club server is listening/),
            )
            .withStartupTimeout(120_000)
            .start();

        this.serverUrl = `http://${this.server.getHost()}:${this.server.getMappedPort(SERVER_PORT)}/`;

        this.web = await new GenericContainer("ghcr.io/friendsofbc/bcweb:main")
            .withExposedPorts(WEB_PORT)
            .withWaitStrategy(Wait.forHttp("/", WEB_PORT))
            .withStartupTimeout(120_000)
            .start();

        this.webUrl = `http://${this.web.getHost()}:${this.web.getMappedPort(WEB_PORT)}/`;

        await this.startBot();
    }

    public botLogs(): string {
        return this.botOutput;
    }

    public async stop(): Promise<void> {
        await this.stopBot();
        await this.web?.stop();
        await this.server?.stop();
        await this.mongo?.stop();
        await this.network?.stop();
        if (this.configDirectory) {
            await rm(this.configDirectory, { force: true, recursive: true });
        }
    }

    private async seedAccounts(): Promise<void> {
        if (!this.mongo) {
            throw new Error("MongoDB container did not start");
        }

        const client = new MongoClient(
            `mongodb://${this.mongo.getHost()}:${this.mongo.getMappedPort(MONGO_PORT)}`,
            { directConnection: true },
        );

        try {
            await client.connect();
            const now = Date.now();
            const accounts = [
                await this.accountDocument({ ...BOT }, now),
                await this.accountDocument({ ...PLAYER }, now),
            ];
            await client
                .db(DATABASE_NAME)
                .collection("Accounts")
                .insertMany(accounts);
        } finally {
            await client.close();
        }
    }

    private async accountDocument(
        account: AccountSeed,
        now: number,
    ): Promise<Record<string, unknown>> {
        return {
            AccountName: account.accountName.toUpperCase(),
            Appearance: [],
            AssetFamily: "Female3DCG",
            BlackList: [],
            Creation: now,
            Email: "",
            FriendList: [],
            ItemPermission: 2,
            LastLogin: now,
            Log: [
                { Group: "Disclaimer", Name: "Accepted", Value: 1 },
                { Group: "MainHall", Name: "IntroductionDone" },
            ],
            Lovership: [],
            MemberNumber: account.memberNumber,
            Money: 100,
            Name: account.name,
            OnlineSharedSettings: {
                GameVersion: "R999",
            },
            Password: await hash(account.password.toUpperCase(), 10),
            WhiteList: [],
        };
    }

    private async startBot(): Promise<void> {
        this.configDirectory = await mkdtemp(
            join(tmpdir(), "ropeybot-playwright-"),
        );
        const configPath = join(this.configDirectory, "config.json");
        await writeFile(
            configPath,
            JSON.stringify({
                env: "test",
                game: "mines",
                password: BOT.password,
                superusers: [],
                url: this.serverUrl,
                user: BOT.accountName,
                room: {
                    Admin: [BOT.memberNumber],
                    Background: "KidnapLeague",
                    Ban: [],
                    BlockCategory: [],
                    Description: "Test",
                    Game: "",
                    Language: "EN",
                    Limit: 10,
                    Name: ROOM_NAME,
                    Private: false,
                    Space: "X",
                },
            }),
        );

        const repositoryRoot = resolve(__dirname, "..");
        const tsxCli = resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs");
        const bot = spawn(
            process.execPath,
            [tsxCli, "src/main.ts", configPath],
            {
                cwd: resolve(repositoryRoot, "apps/ropeybot"),
                env: process.env,
            },
        );
        this.bot = bot;

        const capture = (chunk: Buffer) => {
            this.botOutput += chunk.toString();
        };
        bot.stdout.on("data", capture);
        bot.stderr.on("data", capture);

        await this.waitForBot(bot);
    }

    private waitForBot(bot: ChildProcessWithoutNullStreams): Promise<void> {
        const readyMessage = "Starting game: Mines";
        return new Promise((resolvePromise, reject) => {
            const timeout = setTimeout(() => {
                cleanup();
                reject(
                    new Error(
                        `The mines bot did not start in time.\n${this.botOutput}`,
                    ),
                );
            }, 60_000);
            const onData = () => {
                if (this.botOutput.includes(readyMessage)) {
                    cleanup();
                    resolvePromise();
                }
            };
            const onExit = (
                code: number | null,
                signal: NodeJS.Signals | null,
            ) => {
                cleanup();
                reject(
                    new Error(
                        `The mines bot exited during startup (code ${code}, signal ${signal}).\n${this.botOutput}`,
                    ),
                );
            };
            const cleanup = () => {
                clearTimeout(timeout);
                bot.stdout.off("data", onData);
                bot.stderr.off("data", onData);
                bot.off("exit", onExit);
            };

            bot.stdout.on("data", onData);
            bot.stderr.on("data", onData);
            bot.on("exit", onExit);
            onData();
        });
    }

    private async stopBot(): Promise<void> {
        if (!this.bot || this.bot.exitCode !== null) return;
        const bot = this.bot;
        bot.kill("SIGTERM");
        await Promise.race([
            new Promise<void>((resolvePromise) =>
                bot.once("exit", () => resolvePromise()),
            ),
            new Promise<void>((resolvePromise) =>
                setTimeout(() => {
                    if (bot.exitCode === null) bot.kill("SIGKILL");
                    resolvePromise();
                }, 10_000),
            ),
        ]);
    }
}
