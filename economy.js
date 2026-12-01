

const PREFIX = "§b§l☁ BANK §8» §r";
const ERR = PREFIX + "§c✖ ";
const OK  = PREFIX + "§a✔ ";

function getExchange(server){
	const data = server.persistentData;
	let ex = data.getCompound("exchange");

	if (ex.isEmpty()) {
		ex.putInt("minecraft:diamond", 100);
	}

	data.put("exchange", ex);
	return ex;
}

function getRate(server, key){
	let ex = getExchange(server);
	if (!ex.contains(key)) return 0;

	return ex.getInt(key);
}

function setRate(server, key, newRate){
	if (newRate <= 0) return 0;
	let ex = getExchange(server);

	ex.putInt(key, newRate);

	return 1;
}

function removeRate(server, key){
	let ex = getExchange(server);
	if (!ex.contains(key)) return 0;
	
	ex.remove(key);

	return 1;
}

function reply(ctx, msg){
	ctx.source.sendSystemMessage(Text.of(msg));
}

function addEntry(ctx, itemId, rate){
	let server = ctx.source.server;

	if (Item.of(itemId).isEmpty()) {
		reply(ctx, `${ERR}Unknown item: §f${itemId}`);
		return 0;
	}

	if (!setRate(server, itemId, rate)) {
		reply(ctx, `${ERR}Rate must be a positive number.`);
		return 0;
	}

	reply(ctx, `${OK}Exchange set: §f${prettyName(itemId)} §7= §e${rate} §6CR`);
	return 1;
}

function removeEntry(ctx, itemId){
	let server = ctx.source.server;

	if (!removeRate(server, itemId)) {
		reply(ctx, `${ERR}Not in the exchange: §f${itemId}`);
		return 0;
	}

	reply(ctx, `${OK}Removed item from exchange: §f${prettyName(itemId)}`);
	return 1;
}

function listEntries(ctx){
	const ex = getExchange(ctx.source.server);
	let entries = []

	ex.getAllKeys().forEach(key => {
		let id = String(key);
		entries.push({ id: id, rate: ex.getInt(id) });
	})

	entries.sort((a,b) => b.rate - a.rate);

	reply(ctx, `${PREFIX}§7Exchange Rates §8(${entries.length})`);
	entries.forEach(e => {
		reply(ctx, ` §8• §f${prettyName(e.id)} §7= §e${e.rate} §6CR §8(${e.id})`);
	});

	return 1;
}


function prettyName(itemId){
	let name = String(itemId).split(":")[1].replace(/_/g, " ");
	return name.charAt(0).toUpperCase() + name.slice(1);
}

function getBalance(server, player){
	return server.persistentData.getLong("credits_" + String(player.uuid))
}

function setBalance(server, player, amount){
	server.persistentData.putLong("credits_" + String(player.uuid), amount)
}

function showBalance(ctx){
	let player = ctx.source.player;
	if (!player) return 0;
	let server = ctx.source.server;

	player.tell(`${PREFIX}§7Balance: §e${getBalance(server, player)} §6CR`);
	return 1;
}

function withdraw(ctx, itemId, amount){
	let player = ctx.source.player;
	if (!player) return 0;
	let server = ctx.source.server;

	let rate = getRate(server, itemId)
	if (rate <= 0) {
		player.tell(`${ERR}That item can't be redeemed for credits.`);
		return 0;
	}
	else if (amount > 512) {
		player.tell(`${ERR}Max withdrawal is §f512 §cat a time §7(prevents lag).`);
		return 0;
	}
	else {
		let balance = getBalance(server, player);
		let cost = amount * rate;
		let newBalance = balance - cost;

		if (newBalance < 0 || amount <= 0) {
			player.tell(`${ERR}Insufficient funds or invalid amount.`);
			return 0;
		}
		else {
			setBalance(server, player, newBalance);
			let stackSize = Item.of(itemId).maxStackSize;
			let origAmount = amount;
			let amountGiven = 0

			while (amount > 0) {
				amountGiven = Math.min(amount, stackSize)
				player.give(Item.of(itemId, amountGiven));
				amount -= amountGiven;
			}

			player.tell(`${OK}Withdrew §f${origAmount}x ${prettyName(itemId)} §7for §e${cost} §6CR`);
			player.tell(`${PREFIX}§7New balance: §e${newBalance} §6CR`);
		}
	}
	return 1;
}

function suggestExchangeITems(ctx, builder){
	const ex = getExchange(ctx.source.server);
	const typed = String(builder.remaining).toLowerCase();

	ex.getAllKeys().forEach(key => {
		let id = String(key);

		if (id.startsWith(typed) || id.split(":")[1].startsWith(typed)) builder.suggest(id);
	});

	return builder.buildFuture();
}

ServerEvents.commandRegistry(event => {
	const swap = event.commands.literal("swap")
		.executes(ctx => {

			let player = ctx.source.player;
			if (!player) return 0;
			let server = ctx.source.server;

			const heldItem = {
				"id": String(player.mainHandItem.id),
				"count": player.mainHandItem.count
			}

			let rate = getRate(server, heldItem.id);
			if (rate <= 0) {
				player.tell(`${ERR}Hold a valid item to exchange.`);
				return 0;
			}
			else {
				let balance = getBalance(server, player);
				let newBalance = balance + (rate * heldItem.count);

				player.mainHandItem.shrink(heldItem.count);
				setBalance(server, player, newBalance);

				player.tell(`${OK}Deposited §f${heldItem.count}x ${prettyName(heldItem.id)} §7for §e${rate * heldItem.count} §6CR`);
				player.tell(`${PREFIX}§7New balance: §e${newBalance} §6CR`);
			}

			return 1;
		})
		.then(
			event.commands.literal("add")
				.requires(src => src.hasPermission(2))
				.then(
					event.commands.argument("rate", event.arguments.INTEGER.create(event))
						.executes(ctx => {
							let player = ctx.source.player;
							if (!player) {
								reply(ctx, `${ERR}Console must specify an item ID.`);
								return 0;
							}

							let itemId = String(player.mainHandItem.id);
							let rate = event.arguments.INTEGER.getResult(ctx, "rate");

							return addEntry(ctx, itemId, rate);
						})
						.then(
							event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
								.executes(ctx => addEntry(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item")), event.arguments.INTEGER.getResult(ctx, "rate")))
						)
				)
		)
		.then(
			event.commands.literal("remove")
				.requires(src => src.hasPermission(2))
				.then(
					event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
						.suggests((ctx, builder) => suggestExchangeITems(ctx, builder))
						.executes(ctx => removeEntry(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item"))))
				)
		)
		.then(
			event.commands.literal("list")
				.executes(ctx => listEntries(ctx))
		)
		.then(
			event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
				.suggests((ctx, builder) => suggestExchangeITems(ctx, builder))
				.then(
					event.commands.argument("amount", event.arguments.INTEGER.create(event))
						.executes(ctx => withdraw(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item")), event.arguments.INTEGER.getResult(ctx, "amount")))
				)
		);
	event.register(swap);

	const pay = event.commands.literal("pay")
		.then(
			event.commands.argument("target", event.arguments.PLAYER.create(event))
				.then(
					event.commands.argument("amount", event.arguments.INTEGER.create(event))
						.executes(ctx => {
							let player = ctx.source.player;
							if (!player) return 0;
							let server = ctx.source.server;

							const target = event.arguments.PLAYER.getResult(ctx, "target");
							const amount = event.arguments.INTEGER.getResult(ctx, "amount");

							let senderBalance = getBalance(server, player);

							if (String(target.uuid) === String(player.uuid) || amount > senderBalance || amount <= 0) {
								player.tell(`${ERR}Invalid transaction.`);
								return 0;
							}
							else {
								let receiverBalance = getBalance(server, target);

								setBalance(server, player, (senderBalance - amount));
								setBalance(server, target, (receiverBalance + amount));

								player.tell(`${OK}Sent §e${amount} §6CR §7→ §f${target.username}`);
								target.tell(`${OK}Received §e${amount} §6CR §7← §f${player.username}`);
							}
							return 1;
						})
				)
		);
	event.register(pay);

	const bank = event.commands.literal("bank")
		.executes(ctx => showBalance(ctx));
	event.register(bank);

	const balance = event.commands.literal("balance")
		.executes(ctx => showBalance(ctx));
	event.register(balance);
})
