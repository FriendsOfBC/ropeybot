import { MongoDBContainer } from "@testcontainers/mongodb";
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
import { type Page, expect } from "@playwright/test";

const DATABASE_NAME = "BondageClubDatabase";
const MONGO_PORT = 27017;
const SERVER_PORT = 4288;
const WEB_PORT = 80;

const BOT = {
    accountName: "e2ebot",
    name: "E2E Bot",
    memberNumber: 999999,
};

const PLAYER_NAMES = ["Astriel"];

const PASSWORD = "testpassword";
const PASSWORD_HASH =
    "$2b$10$YL94ykvcW2RAHg7rFoQ/YeE8KUbWI8q5bLccErvYoFb8hBeyvukya";

interface AccountSeed {
    accountName: string;
    memberNumber: number;
    name: string;
}

interface Creds {
    accountName: string;
    password: string;
}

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
    private nextPlayer = 0;
    private mongoClient?: MongoClient;

    public async start(): Promise<void> {
        this.network = await new Network().start();

        this.mongo = await new MongoDBContainer("mongo:8.0")
            .withNetwork(this.network)
            .withNetworkAliases("mongo")
            .withTmpFs({ "/data/db": "rw" })
            .start();

        this.mongoClient = new MongoClient(
            `mongodb://${this.mongo.getHost()}:${this.mongo.getMappedPort(MONGO_PORT)}`,
            { directConnection: true },
        );
        await this.mongoClient.connect();

        await this.seedAccount({
            accountName: BOT.accountName,
            memberNumber: BOT.memberNumber,
            name: BOT.name,
        });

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
    }

    public botLogs(): string {
        return this.botOutput;
    }

    public async stop(): Promise<void> {
        await this.web?.stop();
        await this.server?.stop();
        await this.mongo?.stop();
        await this.network?.stop();
        await this.mongoClient?.close();
    }

    public async loadClub(page: Page) {
        await page.addInitScript((serverUrl) => {
            window.addEventListener("load", () => {
                (
                    globalThis as typeof globalThis & {
                        CommonGetServer: () => string;
                    }
                ).CommonGetServer = () => serverUrl;
            });
        }, this.serverUrl);

        await page.goto(this.webUrl);
    }

    public async getAccount(): Promise<Creds> {
        const accountName = PLAYER_NAMES[this.nextPlayer % PLAYER_NAMES.length];
        this.nextPlayer++;

        await this.seedAccount({
            accountName,
            memberNumber: this.nextPlayer,
            name: accountName,
        });

        return {
            accountName,
            password: PASSWORD,
        };
    }

    public async login(page: Page, creds: Creds) {
        await page.locator("#InputName").fill(creds.accountName);
        await page.locator("#InputPassword").fill(creds.password);
        await page.locator("#login-login-button").click();

        await expect.poll(() => {
            return page.evaluate(() => {
                // @ts-ignore
                return Player.Name;
            });
        }).not.toEqual("");
    }

    public async joinRoom(page: Page, roomName: string) {
        await page.evaluate((rn) => {
            // @ts-ignore
            ServerRoomJoin(rn);
        }, roomName);
    }

    public makeConnector(): API_Connector {
        return new API_Connector(
            this.serverUrl,
            BOT.accountName,
            PASSWORD,
            "test",
        );
    }

    public async botMakeRoom(
        connector: API_Connector,
        roomName: string,
    ): Promise<void> {
        await connector.joinOrCreateRoom({
            Admin: [BOT.memberNumber],
            Background: "KidnapLeague",
            Ban: [],
            BlockCategory: [],
            Description: "Test",
            Game: "",
            Language: "EN",
            Limit: 10,
            Name: roomName,
            Private: false,
            Space: "X",
        });
    }

    private async seedAccount(accountData: AccountSeed): Promise<void> {
        const now = Date.now();
        const account = await this.accountDocument(
            {
                accountName: accountData.accountName,
                memberNumber: accountData.memberNumber,
                name: accountData.accountName,
            },
            now,
        );
        await this.mongoClient!.db(DATABASE_NAME)
            .collection("Accounts")
            .insertOne(account);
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
            Password: PASSWORD_HASH,
            WhiteList: [],
        };
    }
}
