let adminMenus = [];
let adminOrders = [];
let offlineCart = {};

let storeOpen = false;
let storeReady = false;
let offlineSubmitting = false;

let activeAdminTab = "orders";

let refreshVersion = 0;
let historyVersion = 0;
let salesVersion = 0;
let toastTimer;

const el = id => document.getElementById(id);


// =====================================
// 공통 기능
// =====================================

function formatPrice(price) {
    return Number(price).toLocaleString("ko-KR") + "원";
}

function escapeHTML(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
}

function getToday() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());

    const date = Object.fromEntries(
        parts.map(part => [part.type, part.value])
    );

    return `${date.year}-${date.month}-${date.day}`;
}

function updateClock() {
    el("currentTime").textContent =
        new Date().toLocaleString("ko-KR", {
            timeZone: "Asia/Seoul"
        });
}

function showToast(message) {
    const toast = el("toast");

    toast.textContent = message;
    toast.hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.hidden = true;
    }, 3000);
}


// =====================================
// 서버 통신
// =====================================

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        cache: "no-store",
        ...options
    });

    if (response.status === 401) {
        throw new Error("운영자 인증이 필요합니다.");
    }

    const type =
        response.headers.get("content-type") || "";

    if (!type.includes("application/json")) {
        throw new Error("서버 연결을 확인해주세요.");
    }

    const data = await response.json();

    if (!response.ok) {
        throw new Error(
            data.error || "요청에 실패했습니다."
        );
    }

    return data;
}

function sendJSON(url, method, data = {}) {
    return apiRequest(url, {
        method,
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(data)
    });
}


// =====================================
// 전체 데이터 불러오기
// =====================================

async function loadAdminData() {
    const version = ++refreshVersion;

    const today = getToday();

    try {
        const [menus, orders, store, sales] =
            await Promise.all([
                apiRequest("/api/menus"),
                apiRequest(`/api/admin/orders?date=${today}`),
                apiRequest("/api/store"),
                apiRequest(`/api/admin/sales?date=${today}`)
            ]);

        if (version !== refreshVersion) return;

        adminMenus = menus;
        adminOrders = orders.sort((a, b) => a.id - b.id);

        storeOpen = store.is_open;
        storeReady = true;

        for (const id of Object.keys(offlineCart)) {
            const menu = adminMenus.find(
                m => m.id === Number(id)
            );

            if (!menu || menu.sold_out) {
                delete offlineCart[id];
            }
        }

        updateStoreStatus();
        updateDashboard(sales);
        renderOrders();
        renderOfflineMenus();
        updateOfflineCart();
        renderAdminMenus();

        document.querySelector(".live-badge")
            .textContent = "● LIVE";

    } catch (error) {
        if (version !== refreshVersion) return;

        storeReady = false;
        updateStoreStatus();
        updateOfflineCart();

        document.querySelector(".live-badge")
            .textContent = "연결 확인 필요";

        showToast(error.message);
    }
}

async function refreshAll() {
    await loadAdminData();

    if (activeAdminTab === "history") {
        await loadHistory();
    }

    if (activeAdminTab === "sales") {
        await loadSales();
    }
}


// =====================================
// 영업 관리
// =====================================

function updateStoreStatus() {
    const status = el("storeStatus");
    const button = el("storeToggleBtn");

    if (!storeReady) {
        status.textContent = "연결 확인 필요";
        button.disabled = true;
        return;
    }

    button.disabled = false;

    if (storeOpen) {
        status.textContent = "● 영업 중";
        status.className = "store-status open";

        button.textContent = "영업 종료";
        button.className = "store-toggle-btn close-store";

        el("storeDescription").textContent =
            "현재 모바일 주문과 현장 주문을 받고 있습니다.";

    } else {
        status.textContent = "● 영업 종료";
        status.className = "store-status closed";

        button.textContent = "영업 시작";
        button.className = "store-toggle-btn open-store";

        el("storeDescription").textContent =
            "신규 주문이 중단되었습니다. 기존 주문은 처리할 수 있습니다.";
    }

    el("offlineClosedMessage").hidden = storeOpen;
}

async function toggleStore() {
    if (!storeReady) return;

    const next = !storeOpen;

    if (!confirm(
        next
            ? "영업을 시작하시겠습니까?"
            : "영업을 종료하시겠습니까?"
    )) return;

    el("storeToggleBtn").disabled = true;

    try {
        const result = await sendJSON(
            "/api/admin/store",
            "PATCH",
            { is_open: next }
        );

        showToast(result.message);

    } catch (error) {
        alert(error.message);

    } finally {
        await refreshAll();
    }
}


// =====================================
// 대시보드
// =====================================

function updateDashboard(sales) {
    const validOrders = adminOrders.filter(
        order => !order.cancelled
    );

    const count = status =>
        validOrders.filter(
            order => order.status === status
        ).length;

    el("totalOrders").textContent =
        validOrders.length + "건";

    el("totalOrders").previousElementSibling.textContent =
        "오늘 주문 · 취소 제외";

    el("waitingOrders").textContent =
        count("접수") + "건";

    el("cookingOrders").textContent =
        count("조리 중") + "건";

    el("completedOrders").textContent =
        count("완료") + "건";

    el("todaySales").textContent =
        formatPrice(sales.total_amount);

    el("todayQuantity").textContent =
        sales.total_quantity + "개";

    let cancelInfo = el("cancelInfo");

    if (!cancelInfo) {
        cancelInfo = document.createElement("div");

        cancelInfo.id = "cancelInfo";

        cancelInfo.style.cssText = `
            background:#fff1f2;
            color:#be123c;
            padding:13px 20px;
            border-radius:12px;
            margin-bottom:20px;
            font-weight:700;
            font-size:14px;
        `;

        document.querySelector(".dashboard")
            .insertAdjacentElement("afterend", cancelInfo);
    }

    cancelInfo.textContent =
        `오늘 취소된 주문 ${sales.cancelled_count}건`;
}


// =====================================
// 상태 표시
// =====================================

function getStatusClass(status) {
    if (status === "접수") return "waiting";
    if (status === "조리 중") return "cooking";
    if (status === "완료") return "complete";

    return "";
}

function getStatusBadge(order) {
    if (order.cancelled) {
        return `
            <span class="badge"
                  style="background:#fee2e2;color:#dc2626">
                주문 취소
            </span>
        `;
    }

    return `
        <span class="badge ${getStatusClass(order.status)}">
            ${escapeHTML(order.status)}
        </span>
    `;
}


// =====================================
// 주문 처리 버튼
// =====================================

function getOrderAction(order) {
    const id = Number(order.id);

    if (order.cancelled) {
        return `
            <div style="
                width:100%;
                padding:15px;
                text-align:center;
                background:#fee2e2;
                color:#b91c1c;
                border-radius:12px;
            ">
                <strong>주문 취소 완료</strong>

                <p style="font-size:13px;margin-top:5px">
                    ${escapeHTML(order.cancelled_by)} 취소
                </p>

                <p style="font-size:12px">
                    ${escapeHTML(order.cancelled_at)}
                </p>
            </div>
        `;
    }

    if (order.status === "접수") {
        return `
            <button class="cooking-btn"
                    onclick="changeOrderStatus(
                        ${id}, '조리 중', this
                    )">
                조리 시작
            </button>

            <button
                style="background:#dc2626;color:white"
                onclick="cancelAdminOrder(${id})">

                주문 취소

            </button>
        `;
    }

    if (order.status === "조리 중") {
        return `
            <button class="complete-btn"
                    onclick="changeOrderStatus(
                        ${id}, '완료', this
                    )">
                조리 완료
            </button>
        `;
    }

    if (order.picked_up) {
        return `
            <div class="pickup-finished"
                 style="width:100%">
                ✓ 음식 전달 완료
            </div>
        `;
    }

    if (order.has_pickup) {
        return `
            <div style="width:100%">

                <div class="completed-text">
                    ✓ 조리 완료 · 수령 대기
                </div>

                <button class="pickup-btn"
                        onclick="confirmPickup(${id})">
                    🎫 수령표 확인
                </button>

            </div>
        `;
    }

    return `
        <div class="completed-text">
            ✓ 조리 완료
        </div>
    `;
}


// =====================================
// 통합 주문 목록
// =====================================

function renderOrders() {

    if (!adminOrders.length) {
        el("orderList").innerHTML = `
            <p class="empty-message">
                오늘 접수된 주문이 없습니다.
            </p>
        `;

        return;
    }

    el("orderList").innerHTML =
        adminOrders.map(order => {

            const items = order.items.map(item => `
                <div class="cart-item">
                    <span>
                        ${escapeHTML(item.emoji)}
                        ${escapeHTML(item.name)}
                    </span>
                    <strong>${item.quantity}개</strong>
                </div>
            `).join("");

            const type = order.order_type === "모바일"
                ? "mobile"
                : "offline";

            const cardStyle = order.cancelled
                ? "border-top:5px solid #dc2626;background:#fff8f8"
                : "";

            return `
                <div class="order-card ${
                    getStatusClass(order.status)
                }" style="${cardStyle}">

                    <div class="order-card-header">

                        <h3>#${Number(order.id)}</h3>

                        <span class="badge ${type}">
                            ${escapeHTML(order.order_type)}
                        </span>

                        ${getStatusBadge(order)}

                    </div>

                    <div class="order-time">
                        ${escapeHTML(order.created_at)}
                    </div>

                    <div class="order-items">
                        ${items}
                    </div>

                    <div class="order-card-total">

                        <span>
                            ${order.cancelled
                                ? "취소 금액"
                                : "주문 금액"}
                        </span>

                        <strong style="${
                            order.cancelled
                                ? "color:#dc2626;text-decoration:line-through"
                                : ""
                        }">
                            ${formatPrice(order.total_price)}
                        </strong>

                    </div>

                    ${order.status === "접수"
                        && !order.cancelled ? `
                        <div class="payment-guide">
                            📱 QR 결제 체험용 주문입니다.
                        </div>
                    ` : ""}

                    <div class="order-actions">
                        ${getOrderAction(order)}
                    </div>

                </div>
            `;
        }).join("");
}


// =====================================
// 운영자 주문 취소
// =====================================

async function cancelAdminOrder(orderId) {

    if (!confirm(
        `#${orderId} 주문을 취소하시겠습니까?\n\n` +
        "취소한 주문은 복구할 수 없습니다.\n" +
        "시연용 주문으로 실제 환불은 발생하지 않습니다."
    )) return;

    try {
        const result = await sendJSON(
            `/api/admin/orders/${orderId}/cancel`,
            "POST"
        );

        showToast(`#${orderId} ${result.message}`);

    } catch (error) {
        alert(error.message);

    } finally {
        await refreshAll();
    }
}


// =====================================
// 주문 상태 변경
// =====================================

async function changeOrderStatus(orderId, status, button) {

    if (status === "조리 중") {

        if (!confirm(
            "주문을 확인하셨나요?\n" +
            "조리를 시작하면 주문을 취소할 수 없습니다."
        )) return;
    }

    button.disabled = true;

    try {
        await sendJSON(
            `/api/admin/orders/${orderId}/status`,
            "PATCH",
            { status }
        );

        showToast(`#${orderId} ${status}`);

    } catch (error) {
        alert(error.message);

    } finally {
        await refreshAll();
    }
}


// =====================================
// 음식 수령 확인
// =====================================

async function confirmPickup(orderId) {

    const input = prompt(
        `주문번호 #${orderId}\n\n` +
        "손님의 6자리 수령 확인코드를 입력해주세요."
    );

    if (input === null) return;

    const code = input.trim();

    if (!/^[0-9]{6}$/.test(code)) {
        alert("6자리 숫자를 입력해주세요.");
        return;
    }

    if (!confirm(
        `#${orderId} 음식 전달을 완료하시겠습니까?`
    )) return;

    try {
        const result = await sendJSON(
            `/api/admin/orders/${orderId}/pickup`,
            "POST",
            { pickup_code: code }
        );

        alert("✅ " + result.message);

    } catch (error) {
        alert(error.message);

    } finally {
        await refreshAll();
    }
}


// =====================================
// 탭 전환
// =====================================

function showAdminTab(tab, button) {

    activeAdminTab = tab;

    ["orders", "offline", "menus", "history", "sales"]
        .forEach(section => {

            el(section + "Section").hidden =
                section !== tab;
        });

    document.querySelectorAll(".admin-tab")
        .forEach(btn => {

            btn.classList.remove("active");
        });

    button.classList.add("active");

    refreshAll();
}


// =====================================
// 현장 주문
// =====================================

function renderOfflineMenus() {

    el("offlineMenuList").innerHTML =
        adminMenus.map(menu => {

            const id = Number(menu.id);

            const quantity = offlineCart[id] || 0;

            const disabled =
                !storeOpen ||
                !storeReady ||
                offlineSubmitting;

            return `
                <div class="menu-card ${
                    menu.sold_out ? "sold-out" : ""
                }">

                    <div class="menu-icon">
                        ${escapeHTML(menu.emoji)}
                    </div>

                    <div class="menu-info">
                        <h3>${escapeHTML(menu.name)}</h3>
                        <p>${escapeHTML(menu.description)}</p>
                        <strong class="menu-price">
                            ${formatPrice(menu.price)}
                        </strong>
                    </div>

                    ${menu.sold_out ? `
                        <span class="sold-out-label">품절</span>
                    ` : `
                        <div class="quantity-control">

                            <button
                                onclick="changeOfflineQuantity(${id}, -1)"
                                ${disabled || quantity === 0
                                    ? "disabled" : ""}>
                                −
                            </button>

                            <span>${quantity}</span>

                            <button class="plus-btn"
                                onclick="changeOfflineQuantity(${id}, 1)"
                                ${disabled ? "disabled" : ""}>
                                +
                            </button>

                        </div>
                    `}

                </div>
            `;
        }).join("");
}

function changeOfflineQuantity(id, change) {

    if (!storeOpen || !storeReady || offlineSubmitting) {
        return;
    }

    const menu = adminMenus.find(m => m.id === id);

    if (!menu || menu.sold_out) return;

    const quantity = (offlineCart[id] || 0) + change;

    if (quantity > 99) {
        showToast("최대 99개까지 주문 가능합니다.");
        return;
    }

    if (quantity <= 0) {
        delete offlineCart[id];

    } else {
        offlineCart[id] = quantity;
    }

    renderOfflineMenus();
    updateOfflineCart();
}

function updateOfflineCart() {

    let total = 0;
    let html = "";

    adminMenus.forEach(menu => {

        const quantity = offlineCart[menu.id] || 0;

        if (quantity && !menu.sold_out) {

            const amount = menu.price * quantity;

            total += amount;

            html += `
                <div class="cart-item">
                    <span>
                        ${escapeHTML(menu.name)} × ${quantity}
                    </span>
                    <strong>${formatPrice(amount)}</strong>
                </div>
            `;
        }
    });

    el("offlineCartList").innerHTML = html || `
        <p class="empty-message">
            선택한 메뉴가 없습니다.
        </p>
    `;

    el("offlineTotalPrice").textContent =
        formatPrice(total);

    const button = el("offlineOrderBtn");

    button.disabled =
        !total ||
        !storeOpen ||
        !storeReady ||
        offlineSubmitting;

    button.textContent = offlineSubmitting
        ? "등록 중..."
        : !storeReady
            ? "연결 확인 중"
            : storeOpen
                ? "현장 주문 등록"
                : "영업 종료";
}

async function submitOfflineOrder() {

    if (
        offlineSubmitting ||
        !storeOpen ||
        !storeReady
    ) return;

    const items = Object.entries(offlineCart)
        .map(([id, quantity]) => ({
            menu_id: Number(id),
            quantity
        }));

    if (!items.length) return;

    if (!confirm("현장 주문을 등록하시겠습니까?")) {
        return;
    }

    offlineSubmitting = true;

    updateOfflineCart();

    try {
        const data = await sendJSON(
            "/api/admin/orders",
            "POST",
            { items }
        );

        alert(
            "✅ 현장 주문 등록 완료\n\n" +
            `주문번호 #${data.order_id}\n` +
            `수령코드 ${data.pickup_code}\n` +
            `주문금액 ${formatPrice(data.total_price)}\n\n` +
            "창을 닫기 전에 손님에게 수령코드를 전달해주세요."
        );

        offlineCart = {};

        showAdminTab(
            "orders",
            document.querySelector(".admin-tab")
        );

    } catch (error) {
        alert(error.message + "\n재등록 전 주문 목록을 확인해주세요.");

    } finally {
        offlineSubmitting = false;

        await loadAdminData();
    }
}


// =====================================
// 메뉴 관리
// =====================================

function renderAdminMenus() {

    el("adminMenuCount").textContent =
        `등록 메뉴 ${adminMenus.length} / 5`;

    el("addMenuBtn").disabled =
        adminMenus.length >= 5;

    el("adminMenuList").innerHTML =
        adminMenus.map(menu => `

            <div class="admin-menu-item">

                <div class="menu-icon">
                    ${escapeHTML(menu.emoji)}
                </div>

                <div class="menu-info">
                    <h3>${escapeHTML(menu.name)}</h3>
                    <p>${escapeHTML(menu.description)}</p>
                    <strong class="menu-price">
                        ${formatPrice(menu.price)}
                    </strong>
                </div>

                <span class="badge ${
                    menu.sold_out ? "waiting" : "complete"
                }">
                    ${menu.sold_out ? "품절" : "판매 중"}
                </span>

                <button class="${
                    menu.sold_out ? "available-btn" : "soldout-btn"
                }"
                    onclick="toggleSoldOut(
                        ${Number(menu.id)},
                        ${!menu.sold_out},
                        this
                    )">

                    ${menu.sold_out ? "품절 해제" : "품절 처리"}

                </button>

                <button class="delete-menu-btn"
                        onclick="deleteMenu(${Number(menu.id)}, this)"
                        ${adminMenus.length <= 3
                            ? "disabled" : ""}>
                    삭제
                </button>

            </div>
        `).join("");
}

async function toggleSoldOut(id, soldOut, button) {

    const menu = adminMenus.find(m => m.id === id);

    if (!menu) return;

    const action = soldOut ? "품절 처리" : "품절 해제";

    if (!confirm(`${menu.name} ${action}하시겠습니까?`)) {
        return;
    }

    button.disabled = true;

    try {
        await sendJSON(
            `/api/admin/menus/${id}/sold-out`,
            "PATCH",
            { sold_out: soldOut }
        );

        showToast(`${menu.name} ${action} 완료`);

    } catch (error) {
        alert(error.message);

    } finally {
        await loadAdminData();
    }
}

function openMenuModal() {

    if (adminMenus.length >= 5) {
        showToast("메뉴는 최대 5개입니다.");
        return;
    }

    el("menuForm").reset();

    el("menuModal").showModal();
}

function closeMenuModal() {
    el("menuModal").close();
}

async function addMenu(event) {

    event.preventDefault();

    const button = el("saveMenuBtn");

    if (button.disabled) return;

    const name = el("menuName").value.trim();
    const price = Number(el("menuPrice").value);
    const description = el("menuDescription").value.trim();
    const emoji = el("menuEmoji").value;

    if (!name || !Number.isInteger(price) || price <= 0) {
        alert("메뉴명과 가격을 확인해주세요.");
        return;
    }

    button.disabled = true;

    try {
        const result = await sendJSON(
            "/api/admin/menus",
            "POST",
            { name, price, description, emoji }
        );

        closeMenuModal();

        showToast(result.message);

        await loadAdminData();

    } catch (error) {
        alert(error.message);

    } finally {
        button.disabled = false;
    }
}

async function deleteMenu(id, button) {

    const menu = adminMenus.find(m => m.id === id);

    if (!menu) return;

    if (adminMenus.length <= 3) {
        showToast("최소 3개의 메뉴를 유지해야 합니다.");
        return;
    }

    if (!confirm(
        `${menu.name} 메뉴를 삭제하시겠습니까?\n` +
        "기존 주문 기록은 유지됩니다."
    )) return;

    button.disabled = true;

    try {
        const result = await apiRequest(
            `/api/admin/menus/${id}`,
            { method: "DELETE" }
        );

        delete offlineCart[id];

        showToast(result.message);

    } catch (error) {
        alert(error.message);

    } finally {
        await loadAdminData();
    }
}


// =====================================
// 날짜별 주문 조회
// =====================================

async function loadHistory() {

    const date = el("historyDate").value;

    if (!date) return;

    const version = ++historyVersion;

    try {
        const orders = await apiRequest(
            `/api/admin/orders?date=${encodeURIComponent(date)}`
        );

        if (version !== historyVersion) return;

        const valid = orders.filter(
            order => !order.cancelled
        );

        const total = valid.reduce(
            (sum, order) => sum + Number(order.total_price),
            0
        );

        el("historyCount").textContent =
            `${orders.length}건 (취소 ${orders.length - valid.length}건)`;

        el("historyTotal").textContent =
            formatPrice(total);

        if (!orders.length) {
            el("historyTable").innerHTML = `
                <tr>
                    <td colspan="6">
                        해당 날짜의 주문이 없습니다.
                    </td>
                </tr>
            `;

            return;
        }

        el("historyTable").innerHTML =
            orders.map(order => {

                const items = order.items.map(item =>
                    `${escapeHTML(item.name)} × ${item.quantity}`
                ).join("<br>");

                let extra = "";

                if (order.cancelled) {

                    extra = `
                        <div style="
                            color:#dc2626;
                            margin-top:5px;
                            font-size:12px;
                        ">
                            ${escapeHTML(order.cancelled_by)} 취소
                            <br>
                            ${escapeHTML(order.cancelled_at)}
                        </div>
                    `;

                } else if (order.picked_up) {

                    extra = `
                        <div style="color:#15803d">
                            수령 완료
                        </div>
                    `;

                } else if (
                    order.has_pickup &&
                    order.status === "완료"
                ) {

                    extra = `
                        <button class="primary-btn"
                                style="padding:7px 10px"
                                onclick="confirmPickup(${order.id})">
                            수령 확인
                        </button>
                    `;

                } else if (order.status === "접수") {
                    extra = `
                        <div class="order-actions">
                            ${getOrderAction(order)}
                        </div>
                    `;

                } else if (order.status === "조리 중") {
                    extra = `
                        <div class="order-actions">
                            ${getOrderAction(order)}
                        </div>
                    `;
                }

                return `
                    <tr>
                        <td>#${Number(order.id)}</td>

                        <td>${escapeHTML(order.created_at)}</td>

                        <td>${escapeHTML(order.order_type)}</td>

                        <td>${items}</td>

                        <td style="${
                            order.cancelled
                                ? "text-decoration:line-through;color:#dc2626"
                                : ""
                        }">
                            ${formatPrice(order.total_price)}
                        </td>

                        <td>
                            ${getStatusBadge(order)}
                            ${extra}
                        </td>
                    </tr>
                `;
            }).join("");

    } catch (error) {
        showToast(error.message);
    }
}


// =====================================
// 판매 분석
// =====================================

async function loadSales() {

    const date = el("salesDate").value;

    if (!date) return;

    const version = ++salesVersion;

    try {
        const data = await apiRequest(
            `/api/admin/sales?date=${encodeURIComponent(date)}`
        );

        if (version !== salesVersion) return;

        el("salesOrderCount").textContent =
            data.completed_count + "건";

        el("salesQuantity").textContent =
            data.total_quantity + "개";

        el("salesAmount").textContent =
            formatPrice(data.total_amount);

        const chart = el("salesChart");

        const table = el("salesTable");

        if (!data.sales.length) {
            chart.innerHTML = `
                <p class="empty-message">
                    판매 내역이 없습니다.
                </p>
            `;

            table.innerHTML = `
                <tr>
                    <td colspan="4">
                        완료된 주문이 없습니다.
                    </td>
                </tr>
            `;

            return;
        }

        const max = Math.max(
            ...data.sales.map(item => item.quantity)
        );

        chart.innerHTML = data.sales.map(item => {

            const percent = item.quantity / max * 100;

            return `
                <div class="sales-chart-row">

                    <div class="sales-chart-label">
                        <span>
                            ${escapeHTML(item.emoji)}
                            ${escapeHTML(item.name)}
                        </span>
                        <strong>${item.quantity}개</strong>
                    </div>

                    <div class="sales-bar-background">

                        <div class="sales-bar"
                             style="width:${percent}%">
                        </div>

                    </div>

                </div>
            `;
        }).join("");

        table.innerHTML = data.sales.map((item, index) => `
            <tr>
                <td>${index + 1}위</td>
                <td>
                    ${escapeHTML(item.emoji)}
                    ${escapeHTML(item.name)}
                </td>
                <td>${item.quantity}개</td>
                <td>${formatPrice(item.amount)}</td>
            </tr>
        `).join("");

    } catch (error) {
        showToast(error.message);
    }
}


// =====================================
// 초기 실행
// =====================================

document.addEventListener("DOMContentLoaded", () => {

    el("historyDate").value = getToday();
    el("salesDate").value = getToday();

    el("menuForm").addEventListener("submit", addMenu);

    updateClock();
    loadAdminData();

    setInterval(updateClock, 1000);

    setInterval(() => {
        if (!document.hidden) {
            refreshAll();
        }
    }, 5000);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            refreshAll();
        }
    });
});