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
import { API_Connector } from "bc-bot";
import { Mines } from "../src/games/mines/mines";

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

    private bot?: API_Connector;
    private botOutput = "";
    private game?: Mines;
    private mongo?: StartedTestContainer;
    private network?: StartedNetwork;
    private restoreConsole?: () => void;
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
        const log = console.log;
        const error = console.error;
        console.log = (...args: unknown[]) => {
            this.botOutput += `${args.map(String).join(" ")}\n`;
            log(...args);
        };
        console.error = (...args: unknown[]) => {
            this.botOutput += `${args.map(String).join(" ")}\n`;
            error(...args);
        };
        this.restoreConsole = () => {
            console.log = log;
            console.error = error;
        };

        try {
            const connector = new API_Connector(
                this.serverUrl,
                BOT.accountName,
                BOT.password,
                "test",
            );
            this.bot = connector;
            await connector.joinOrCreateRoom({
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
            });

            console.log("Starting game: Mines");
            connector.accountUpdate({ Nickname: "MineyBot" });
            const mines = new Mines(connector);
            this.game = mines;
            await mines.init();
            connector.setBotDescription(Mines.description);
        } catch (cause) {
            this.restoreConsole();
            this.restoreConsole = undefined;
            throw cause;
        }
    }

    private async stopBot(): Promise<void> {
        this.game?.stop();
        this.game = undefined;
        this.bot?.disconnect();
        this.bot = undefined;
        this.restoreConsole?.();
        this.restoreConsole = undefined;
    }
}
